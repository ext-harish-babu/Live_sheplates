-- Taster Connect (P0) -> Full Subscription Onboarding Upgrade Workflow
-- Non-destructive, idempotent migration.
-- Ensures upgrading a Taster Connect vendor requires full Vendor Onboarding
-- (business/entity details, GST/FSSAI compliance, all mandatory documents,
-- Vendor Partnership Agreement, Operations Verification, Razorpay subscription
-- payment, and final Operations Activation), while keeping the existing Taster
-- listing live on Customer Marketplace until final activation.

BEGIN;

-- 1. Link columns between Taster (p0_connect) listing and Subscription upgrade record
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS upgraded_from_p0_vendor_id uuid REFERENCES public.vendors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS p0_upgraded_to_vendor_id uuid REFERENCES public.vendors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS p0_upgrade_invitation_id uuid REFERENCES public.p0_upgrade_invitations(id) ON DELETE SET NULL;

ALTER TABLE public.p0_upgrade_invitations
  ADD COLUMN IF NOT EXISTS target_vendor_id uuid REFERENCES public.vendors(id) ON DELETE SET NULL;

-- 2. Expand p0_upgrade_invitations statuses for onboarding tracking
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.p0_upgrade_invitations'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.p0_upgrade_invitations DROP CONSTRAINT %I', c.conname);
  END LOOP;

  ALTER TABLE public.p0_upgrade_invitations
    ADD CONSTRAINT p0_upgrade_invitations_status_check
    CHECK (status IN (
      'pending',
      'sent',
      'claim_pending',
      'delivery_failed',
      'onboarding_in_progress',
      'onboarding_submitted',
      'revoked',
      'expired',
      'completed'
    ));
END $$;

DROP INDEX IF EXISTS public.p0_one_live_upgrade_invitation;
CREATE UNIQUE INDEX IF NOT EXISTS p0_one_live_upgrade_invitation
  ON public.p0_upgrade_invitations(vendor_id)
  WHERE status IN ('pending','sent','claim_pending','delivery_failed','onboarding_in_progress','onboarding_submitted');

-- 3. Keep invite / delivery guards aware of in-progress onboarding statuses
CREATE OR REPLACE FUNCTION public.p0_start_upgrade_invitation(
  p_actor uuid,
  p_vendor uuid,
  p_plan_code text,
  p_email text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  vendor_row public.vendors;
  selected_plan uuid;
  invitation_id uuid;
  normalized_email text := lower(trim(p_email));
BEGIN
  IF NOT public.p0_actor_can(p_actor,'upgrade') THEN RAISE EXCEPTION 'Not authorized to upgrade P0 vendors'; END IF;
  SELECT * INTO vendor_row FROM public.vendors WHERE id=p_vendor FOR UPDATE;
  IF vendor_row.id IS NULL OR vendor_row.vendor_kind<>'p0_connect' OR vendor_row.owner_id IS NOT NULL THEN
    RAISE EXCEPTION 'Only an unowned P0 vendor can be upgraded';
  END IF;
  IF vendor_row.p0_upgraded_to_vendor_id IS NOT NULL THEN
    RAISE EXCEPTION 'This Taster vendor has already completed an upgrade';
  END IF;
  IF vendor_row.p0_cancelled_at IS NOT NULL OR vendor_row.verification_status<>'verified'
     OR vendor_row.operational_status<>'active' OR NOT vendor_row.marketplace_visible THEN
    RAISE EXCEPTION 'Vendor must be approved, active and not cancelled before upgrade';
  END IF;
  IF normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'Enter a valid invitation email';
  END IF;
  SELECT id INTO selected_plan FROM public.vendor_plans
  WHERE code=p_plan_code AND active=true AND code IN ('taster','crave','thrive','crown');
  IF selected_plan IS NULL THEN RAISE EXCEPTION 'Select an active Taster, Crave, Thrive or Crown plan'; END IF;

  UPDATE public.p0_upgrade_invitations
  SET status='expired',updated_at=now()
  WHERE vendor_id=p_vendor
    AND status IN ('pending','sent','claim_pending','delivery_failed','onboarding_in_progress')
    AND expires_at<=now();

  SELECT id INTO invitation_id FROM public.p0_upgrade_invitations
  WHERE vendor_id=p_vendor
    AND status IN ('pending','sent','claim_pending','delivery_failed','onboarding_in_progress','onboarding_submitted')
    AND (status='onboarding_submitted' OR expires_at>now())
  FOR UPDATE;
  IF invitation_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.p0_upgrade_invitations
      WHERE id=invitation_id AND invited_email=normalized_email AND plan_id=selected_plan
    ) THEN RAISE EXCEPTION 'A different upgrade invitation or onboarding application is already pending'; END IF;
    RETURN invitation_id;
  END IF;

  INSERT INTO public.p0_upgrade_invitations(vendor_id,invited_email,plan_id,invited_by,expires_at)
  VALUES(p_vendor,normalized_email,selected_plan,p_actor,now()+interval '7 days')
  RETURNING id INTO invitation_id;
  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  SELECT p_actor,profile.role,'p0_upgrade_invitation_started','vendor',p_vendor::text,
    jsonb_build_object('invitation_id',invitation_id,'plan_code',p_plan_code,'invited_email',normalized_email,'expires_at',now()+interval '7 days')
  FROM public.profiles AS profile WHERE profile.id=p_actor;
  RETURN invitation_id;
END
$function$;

CREATE OR REPLACE FUNCTION public.p0_mark_upgrade_invitation(
  p_actor uuid,
  p_invitation uuid,
  p_delivery_status text,
  p_provider_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  invitation public.p0_upgrade_invitations;
  vendor_row public.vendors;
BEGIN
  IF p_delivery_status NOT IN ('sent','claim_pending','delivery_failed') THEN RAISE EXCEPTION 'Invalid invitation delivery status'; END IF;
  SELECT * INTO invitation FROM public.p0_upgrade_invitations WHERE id=p_invitation;
  IF invitation.id IS NULL THEN RAISE EXCEPTION 'Invitation not found'; END IF;
  IF NOT public.p0_actor_can(p_actor,'upgrade') THEN RAISE EXCEPTION 'Not authorized to send upgrade invitations'; END IF;
  SELECT * INTO vendor_row FROM public.vendors WHERE id=invitation.vendor_id FOR UPDATE;
  SELECT * INTO invitation FROM public.p0_upgrade_invitations WHERE id=p_invitation FOR UPDATE;
  IF invitation.status NOT IN ('pending','sent','claim_pending','delivery_failed','onboarding_in_progress') OR invitation.expires_at<=now()
     OR vendor_row.vendor_kind<>'p0_connect' OR vendor_row.p0_cancelled_at IS NOT NULL
     OR vendor_row.p0_upgraded_to_vendor_id IS NOT NULL
     OR vendor_row.operational_status<>'active' OR vendor_row.verification_status<>'verified'
     OR NOT vendor_row.marketplace_visible THEN
    RAISE EXCEPTION 'Invitation is no longer eligible for delivery';
  END IF;
  UPDATE public.p0_upgrade_invitations
  SET status=CASE
      WHEN status='onboarding_in_progress' THEN 'onboarding_in_progress'
      ELSE p_delivery_status
    END,
    provider_user_id=coalesce(p_provider_user_id,provider_user_id),
    updated_at=now()
  WHERE id=p_invitation;
END
$function$;

-- 4. Update p0_complete_upgrade so claiming/opening the invitation transitions
--    the vendor into Full Vendor Onboarding instead of bypassing compliance docs,
--    agreements, Operations verification, Razorpay payment and activation.
CREATE OR REPLACE FUNCTION public.p0_complete_upgrade(p_invitation uuid, p_invitee uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  invitation public.p0_upgrade_invitations;
  vendor_row public.vendors;
  invitee_email text;
  invitee_role public.app_role;
BEGIN
  SELECT email INTO invitee_email FROM auth.users WHERE id=p_invitee;
  IF invitee_email IS NULL THEN RAISE EXCEPTION 'Authenticated invitee not found'; END IF;
  SELECT vendor_id INTO invitation.vendor_id FROM public.p0_upgrade_invitations WHERE id=p_invitation;
  IF invitation.vendor_id IS NULL THEN RAISE EXCEPTION 'Invitation not found'; END IF;
  SELECT * INTO vendor_row FROM public.vendors WHERE id=invitation.vendor_id FOR UPDATE;
  SELECT * INTO invitation FROM public.p0_upgrade_invitations WHERE id=p_invitation FOR UPDATE;
  SELECT role INTO invitee_role FROM public.profiles WHERE id=p_invitee FOR UPDATE;

  IF invitation.status NOT IN ('sent','claim_pending','onboarding_in_progress') OR invitation.expires_at<=now()
     OR lower(invitation.invited_email)<>lower(invitee_email)
     OR (invitation.provider_user_id IS NOT NULL AND invitation.provider_user_id IS DISTINCT FROM p_invitee) THEN
    RAISE EXCEPTION 'Invitation is invalid, expired or belongs to another account';
  END IF;
  IF invitee_role IS DISTINCT FROM 'vendor'::public.app_role THEN
    RAISE EXCEPTION 'The invited account is not a vendor account';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id=p_invitee AND vendor_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.vendors WHERE owner_id=p_invitee AND verification_status <> 'rejected') THEN
    RAISE EXCEPTION 'This account is already linked to a vendor application or store';
  END IF;
  IF vendor_row.id IS NULL OR vendor_row.vendor_kind<>'p0_connect' OR vendor_row.owner_id IS NOT NULL
     OR vendor_row.p0_cancelled_at IS NOT NULL OR vendor_row.p0_upgraded_to_vendor_id IS NOT NULL
     OR vendor_row.verification_status<>'verified' OR vendor_row.operational_status<>'active'
     OR NOT vendor_row.marketplace_visible THEN
    RAISE EXCEPTION 'Vendor is no longer eligible for upgrade';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.vendor_plans WHERE id=invitation.plan_id AND active=true) THEN
    RAISE EXCEPTION 'The selected subscription plan is no longer active';
  END IF;

  IF invitation.status <> 'onboarding_in_progress' OR invitation.provider_user_id IS NULL THEN
    UPDATE public.p0_upgrade_invitations
    SET status='onboarding_in_progress',
        provider_user_id=coalesce(provider_user_id,p_invitee),
        updated_at=now()
    WHERE id=p_invitation;

    INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
    VALUES(p_invitee,'vendor','p0_upgrade_onboarding_started','vendor',vendor_row.id::text,
      jsonb_build_object('invitation_id',p_invitation,'plan_id',invitation.plan_id,'invitee',p_invitee));
  END IF;

  RETURN vendor_row.id;
END
$function$;

-- 5. Atomic cutover inside activate_verified_paid_vendor:
--    When Operations activates an upgraded subscription vendor after document verification,
--    agreement signing and Razorpay payment confirmation, archive the old Taster WhatsApp
--    and retire the prior P0 listing in the exact same transaction.
CREATE OR REPLACE FUNCTION public.activate_verified_paid_vendor(target_vendor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  v_rec record;
  p0_row public.vendors;
  has_paid boolean := false;
  has_rejected_doc boolean := false;
  is_taster boolean := false;
BEGIN
  IF public.current_app_role() NOT IN ('operations','admin') THEN
    RAISE EXCEPTION 'Only Operations or Admin can activate vendors';
  END IF;

  SELECT v.id, v.owner_id, v.name, v.verification_status, v.terms_accepted,
         v.admin_review_required, v.admin_review_status, vp.code AS plan_code,
         v.upgraded_from_p0_vendor_id, v.p0_upgrade_invitation_id
  INTO v_rec
  FROM public.vendors v
  LEFT JOIN public.vendor_plans vp ON vp.id = v.plan_id
  WHERE v.id = target_vendor
  FOR UPDATE OF v;

  IF v_rec.id IS NULL THEN RAISE EXCEPTION 'Vendor not found'; END IF;
  IF v_rec.verification_status <> 'verified' THEN
    RAISE EXCEPTION 'All mandatory documents and verification must be approved before activation';
  END IF;
  IF v_rec.terms_accepted IS NOT TRUE THEN
    RAISE EXCEPTION 'Required vendor agreement must be accepted and signed before activation';
  END IF;
  IF v_rec.admin_review_required IS TRUE AND v_rec.admin_review_status <> 'approved' THEN
    RAISE EXCEPTION 'Super Admin special-case review must be approved before activation';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.vendor_documents
    WHERE vendor_id = target_vendor AND document_status = 'rejected'
  ) INTO has_rejected_doc;
  IF has_rejected_doc THEN
    RAISE EXCEPTION 'Cannot activate vendor while rejected documents remain unresolved';
  END IF;

  is_taster := lower(coalesce(v_rec.plan_code, '')) = 'taster';
  SELECT EXISTS (
    SELECT 1 FROM public.vendor_subscription_payments
    WHERE vendor_id = target_vendor AND status = 'paid'
  ) INTO has_paid;

  IF NOT is_taster AND NOT has_paid THEN
    RAISE EXCEPTION 'Subscription payment must be confirmed before activating vendor';
  END IF;

  IF v_rec.upgraded_from_p0_vendor_id IS NOT NULL THEN
    SELECT * INTO p0_row FROM public.vendors WHERE id = v_rec.upgraded_from_p0_vendor_id FOR UPDATE;
    IF p0_row.id IS NOT NULL AND p0_row.vendor_kind = 'p0_connect' THEN
      IF p0_row.whatsapp_number IS NOT NULL THEN
        INSERT INTO public.p0_vendor_history(vendor_id, historical_whatsapp_number, reason, recorded_by)
        VALUES(p0_row.id, p0_row.whatsapp_number, 'p0_to_subscription_upgrade', coalesce(v_rec.owner_id, actor));
      END IF;

      UPDATE public.vendors
      SET operational_status = 'inactive'::public.operational_status,
          marketplace_visible = false,
          connect_enabled = false,
          store_open_today = false,
          p0_upgraded_to_vendor_id = target_vendor,
          updated_at = now()
      WHERE id = p0_row.id;

      UPDATE public.p0_upgrade_invitations
      SET status = 'completed',
          target_vendor_id = target_vendor,
          updated_at = now()
      WHERE vendor_id = p0_row.id
        AND (id = v_rec.p0_upgrade_invitation_id
             OR target_vendor_id = target_vendor
             OR status IN ('sent','claim_pending','onboarding_in_progress','onboarding_submitted'));

      INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, before_data, after_data)
      VALUES(
        actor,
        public.current_app_role(),
        'p0_vendor_upgraded_and_activated',
        'vendor',
        p0_row.id::text,
        jsonb_build_object(
          'p0_vendor_id', p0_row.id,
          'operational_status', p0_row.operational_status,
          'marketplace_visible', p0_row.marketplace_visible,
          'connect_enabled', p0_row.connect_enabled
        ),
        jsonb_build_object(
          'upgraded_vendor_id', target_vendor,
          'plan_code', v_rec.plan_code,
          'p0_operational_status', 'inactive',
          'p0_marketplace_visible', false
        )
      );
    END IF;
  END IF;

  UPDATE public.vendors
  SET operational_status = 'active'::public.operational_status,
      marketplace_visible = true,
      onboarding_status = 'active',
      subscription_status = 'active',
      grace_period_end = NULL,
      subscription_hidden_at = NULL,
      activated_at = now(),
      activated_by = actor,
      store_open_today = false, -- Never auto-open the store on activation
      updated_at = now()
  WHERE id = target_vendor;

  IF v_rec.owner_id IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id,kind,title,body,entity_type,entity_id)
    VALUES(v_rec.owner_id,'vendor_activation','Your store is now Active',
      format('%s has been activated by Operations. You can now publish products and open your shop.', v_rec.name),
      'vendor',target_vendor::text);
  END IF;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  VALUES(actor,public.current_app_role(),'vendor_activated','vendor',target_vendor::text,
    jsonb_build_object('vendor_name',v_rec.name,'activated_at',now(),'upgraded_from_p0_vendor_id',v_rec.upgraded_from_p0_vendor_id));
END
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
