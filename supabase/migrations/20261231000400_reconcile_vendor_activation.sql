-- Reconcile public.activate_verified_paid_vendor(uuid)
-- Forward, idempotent migration (version 20261231000400 — unique).
--
-- Combines BOTH approved behaviors without dropping either:
--   1. From 20261225000100_p0_upgrade_full_onboarding.sql:
--      - Atomic Taster Connect (P0) -> Subscription upgrade cutover
--      - Archive previous WhatsApp number to public.p0_vendor_history
--      - Retire previous P0 listing (inactive, hidden, connect disabled, closed)
--      - Set p0_upgraded_to_vendor_id and close matching p0_upgrade_invitations
--      - Audit log entry 'p0_vendor_upgraded_and_activated'
--   2. From 20261228000200_vendor_go_live.sql:
--      - Strict actor IS NULL / role authorization gate
--      - Duplicate activation prevention via vendor_go_live.approved_at
--      - vendor_go_live.training_at update
--      - Hold-aware marketplace_visible (stays hidden while vendor_go_live.held = true)
--      - Preserves store_open_today = false (never auto-opens shop on activation)
--
-- Prerequisites:
--   - 20261225000100_p0_upgrade_full_onboarding.sql
--   - 20261225000200_vendor_store_hold.sql
--   - 20261228000200_vendor_go_live.sql
--
-- Note: Contains explicit BEGIN/COMMIT. Run with psql WITHOUT --single-transaction.

BEGIN;

CREATE OR REPLACE FUNCTION public.activate_verified_paid_vendor(target_vendor uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  actor_role public.app_role := public.current_app_role();
  v_rec record;
  p0_row public.vendors;
  has_paid boolean := false;
  has_rejected_doc boolean := false;
  is_taster boolean := false;
  is_go_live_held boolean := false;
BEGIN
  -- 1. Strict authorization check (operations or admin only)
  IF actor IS NULL OR actor_role IS NULL OR actor_role NOT IN ('operations', 'admin') THEN
    RAISE EXCEPTION 'Only Operations or Admin can activate vendors';
  END IF;

  -- 2. Lock vendor row and fetch full activation + P0 upgrade context
  SELECT v.id,
         v.owner_id,
         v.name,
         v.verification_status,
         v.terms_accepted,
         v.admin_review_required,
         v.admin_review_status,
         v.subscription_status,
         v.activated_at,
         vp.code AS plan_code,
         v.upgraded_from_p0_vendor_id,
         v.p0_upgrade_invitation_id
  INTO v_rec
  FROM public.vendors v
  LEFT JOIN public.vendor_plans vp ON vp.id = v.plan_id
  WHERE v.id = target_vendor
  FOR UPDATE OF v;

  IF v_rec.id IS NULL THEN
    RAISE EXCEPTION 'Vendor not found';
  END IF;

  -- 3. Compliance, agreement, special-case review & rejected-doc gates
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
    SELECT 1
    FROM public.vendor_documents
    WHERE vendor_id = target_vendor
      AND document_status = 'rejected'
  ) INTO has_rejected_doc;

  IF has_rejected_doc THEN
    RAISE EXCEPTION 'Cannot activate vendor while rejected documents remain unresolved';
  END IF;

  -- 4. Payment verification gate (Taster plan exempt from paid subscription check)
  is_taster := lower(coalesce(v_rec.plan_code, '')) = 'taster';
  SELECT EXISTS (
    SELECT 1
    FROM public.vendor_subscription_payments
    WHERE vendor_id = target_vendor
      AND status = 'paid'
  ) INTO has_paid;

  IF NOT is_taster AND NOT has_paid THEN
    RAISE EXCEPTION 'Subscription payment must be confirmed before activating vendor';
  END IF;

  -- 5. Duplicate activation prevention (via vendor_go_live approval marker)
  IF EXISTS (
    SELECT 1
    FROM public.vendor_go_live
    WHERE vendor_id = target_vendor
      AND approved_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Already activated. Use the store hold and release controls.';
  END IF;

  -- 6. Atomic P0 Connect (Taster) -> Subscription upgrade cutover
  IF v_rec.upgraded_from_p0_vendor_id IS NOT NULL THEN
    SELECT *
    INTO p0_row
    FROM public.vendors
    WHERE id = v_rec.upgraded_from_p0_vendor_id
    FOR UPDATE;

    IF p0_row.id IS NOT NULL AND p0_row.vendor_kind = 'p0_connect' THEN
      IF p0_row.p0_upgraded_to_vendor_id IS NOT NULL
         AND p0_row.p0_upgraded_to_vendor_id IS DISTINCT FROM target_vendor THEN
        RAISE EXCEPTION 'This Taster vendor has already been upgraded to another subscription store';
      END IF;

      IF p0_row.p0_upgraded_to_vendor_id IS DISTINCT FROM target_vendor THEN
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
          AND (
            id = v_rec.p0_upgrade_invitation_id
            OR target_vendor_id = target_vendor
            OR status IN ('sent', 'claim_pending', 'onboarding_in_progress', 'onboarding_submitted')
          );

        INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, before_data, after_data)
        VALUES(
          actor,
          actor_role,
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
  END IF;

  -- 7. Vendor go-live setup tracking & hold-aware activation
  UPDATE public.vendor_go_live
  SET training_at = coalesce(training_at, now())
  WHERE vendor_id = target_vendor;

  SELECT EXISTS (
    SELECT 1
    FROM public.vendor_go_live
    WHERE vendor_id = target_vendor
      AND held
  ) INTO is_go_live_held;

  UPDATE public.vendors
  SET operational_status = 'active'::public.operational_status,
      marketplace_visible = NOT is_go_live_held,
      onboarding_status = 'active',
      subscription_status = CASE
        WHEN subscription_status IS NULL OR subscription_status = 'awaiting_activation' THEN 'active'
        ELSE subscription_status
      END,
      grace_period_end = CASE WHEN is_go_live_held THEN grace_period_end ELSE NULL END,
      subscription_hidden_at = CASE WHEN is_go_live_held THEN subscription_hidden_at ELSE NULL END,
      activated_at = coalesce(activated_at, now()),
      activated_by = actor,
      store_open_today = false, -- Never auto-open the store on activation
      updated_at = now()
  WHERE id = target_vendor;

  -- 8. Owner notification & activation audit log
  IF v_rec.owner_id IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id, kind, title, body, entity_type, entity_id)
    VALUES(
      v_rec.owner_id,
      'vendor_activation',
      CASE WHEN is_go_live_held THEN 'Account activated for setup' ELSE 'Your store is now Active' END,
      CASE
        WHEN is_go_live_held THEN format(
          '%s is ready for setup. Complete your catalogue and delivery settings. Operations will review your store before it goes live.',
          v_rec.name
        )
        ELSE format(
          '%s has been activated by Operations. You can now publish products and open your shop.',
          v_rec.name
        )
      END,
      'vendor',
      target_vendor::text
    );
  END IF;

  INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES(
    actor,
    actor_role,
    'vendor_activated',
    'vendor',
    target_vendor::text,
    jsonb_build_object(
      'vendor_name', v_rec.name,
      'activated_at', now(),
      'upgraded_from_p0_vendor_id', v_rec.upgraded_from_p0_vendor_id,
      'go_live_held', is_go_live_held
    )
  );
END
$function$;

REVOKE ALL ON FUNCTION public.activate_verified_paid_vendor(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activate_verified_paid_vendor(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
