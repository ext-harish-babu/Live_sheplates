-- 20261210000100_vendor_onboarding_enhancements.sql
-- Non-destructive enhancements for Sheplates Vendor Onboarding, Verification,
-- Separate Razorpay Payment Links, Operations Activation Gating,
-- and Catalogue HSN Code / GST Rate validation.

-- 1. Vendors: non-sensitive classification & lifecycle columns
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS legal_business_name text,
  ADD COLUMN IF NOT EXISTS trade_name text,
  ADD COLUMN IF NOT EXISTS vendor_type text,
  ADD COLUMN IF NOT EXISTS business_entity text,
  ADD COLUMN IF NOT EXISTS gst_registered boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS admin_review_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS admin_review_status text NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS activated_at timestamptz,
  ADD COLUMN IF NOT EXISTS activated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'vendors_admin_review_status_check'
  ) THEN
    ALTER TABLE public.vendors DROP CONSTRAINT vendors_admin_review_status_check;
  END IF;
  ALTER TABLE public.vendors
    ADD CONSTRAINT vendors_admin_review_status_check
    CHECK (admin_review_status IN ('not_required', 'pending', 'approved', 'rejected'));
END $$;

-- Expand onboarding_status CHECK constraints non-destructively (keep all legacy values working)
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.vendors'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%onboarding_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.vendors DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE public.vendors
    ADD CONSTRAINT vendors_onboarding_status_check
    CHECK (onboarding_status IN (
      'draft',
      'registered',
      'email_verified',
      'details_complete',
      'plan_selected',
      'agreement_signed',
      'submitted_for_verification',
      'under_review',
      'correction_required',
      'verified_awaiting_payment',
      'payment_link_sent',
      'payment_pending',
      'payment_confirmed',
      'payment_confirmed_awaiting_activation',
      'active',
      'live'
    ));
END $$;

DO $$
DECLARE
  c record;
BEGIN
  IF to_regclass('public.vendor_onboarding_drafts') IS NOT NULL THEN
    FOR c IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.vendor_onboarding_drafts'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%onboarding_status%'
    LOOP
      EXECUTE format('ALTER TABLE public.vendor_onboarding_drafts DROP CONSTRAINT %I', c.conname);
    END LOOP;
    ALTER TABLE public.vendor_onboarding_drafts
      ADD CONSTRAINT vendor_onboarding_drafts_onboarding_status_check
      CHECK (onboarding_status IN (
        'draft',
        'registered',
        'email_verified',
        'details_complete',
        'plan_selected',
        'agreement_signed',
        'submitted_for_verification',
        'under_review',
        'correction_required',
        'verified_awaiting_payment',
        'payment_link_sent',
        'payment_pending',
        'payment_confirmed',
        'payment_confirmed_awaiting_activation',
        'active',
        'live'
      ));
  END IF;
END $$;

-- 2. Private Vendor Compliance Profiles (restricted to owner, operations, admin; never customer-readable)
CREATE TABLE IF NOT EXISTS public.vendor_compliance_profiles (
  vendor_id uuid PRIMARY KEY REFERENCES public.vendors(id) ON DELETE CASCADE,
  legal_business_name text,
  trade_name text,
  vendor_type text,
  business_entity text,
  authorised_rep_name text,
  authorised_rep_designation text,
  business_email text,
  contact_phone text,
  phone_verified boolean NOT NULL DEFAULT false,
  whatsapp_number text,
  whatsapp_same_as_phone boolean NOT NULL DEFAULT false,
  registered_address text,
  principal_address text,
  same_as_registered_address boolean NOT NULL DEFAULT false,
  premises_ownership text,
  premises_owner_name text,
  premises_owner_relation text,
  gst_registered boolean NOT NULL DEFAULT false,
  gstin text,
  gst_enrolment_eligible boolean NOT NULL DEFAULT false,
  gst_enrolment_number text,
  gst_unregistered_declaration boolean NOT NULL DEFAULT false,
  fssai_licence_type text,
  fssai_business_name text,
  fssai_premises_address text,
  fssai_food_activity text,
  rep_kyc_type text,
  admin_review_required boolean NOT NULL DEFAULT false,
  admin_review_status text NOT NULL DEFAULT 'not_required'
    CHECK (admin_review_status IN ('not_required', 'pending', 'approved', 'rejected')),
  admin_reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  admin_reviewed_at timestamptz,
  admin_review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.vendor_compliance_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vendor_compliance_profiles_select ON public.vendor_compliance_profiles;
CREATE POLICY vendor_compliance_profiles_select ON public.vendor_compliance_profiles
  FOR SELECT USING (
    public.owns_vendor(vendor_id) OR public.current_app_role() IN ('operations', 'admin')
  );

DROP POLICY IF EXISTS vendor_compliance_profiles_insert ON public.vendor_compliance_profiles;
CREATE POLICY vendor_compliance_profiles_insert ON public.vendor_compliance_profiles
  FOR INSERT WITH CHECK (
    public.owns_vendor(vendor_id) OR public.current_app_role() IN ('operations', 'admin')
  );

DROP POLICY IF EXISTS vendor_compliance_profiles_update ON public.vendor_compliance_profiles;
CREATE POLICY vendor_compliance_profiles_update ON public.vendor_compliance_profiles
  FOR UPDATE USING (
    public.owns_vendor(vendor_id) OR public.current_app_role() IN ('operations', 'admin')
  )
  WITH CHECK (
    public.owns_vendor(vendor_id) OR public.current_app_role() IN ('operations', 'admin')
  );

-- 3. Phone OTP verification table for Step 1 contact number verification
CREATE TABLE IF NOT EXISTS public.vendor_phone_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  phone text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  verified_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vendor_phone_verifications_user_phone
  ON public.vendor_phone_verifications (user_id, phone, created_at DESC);

ALTER TABLE public.vendor_phone_verifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vendor_phone_verifications_owner ON public.vendor_phone_verifications;
CREATE POLICY vendor_phone_verifications_owner ON public.vendor_phone_verifications
  FOR ALL USING (user_id = auth.uid() OR public.current_app_role() IN ('operations', 'admin'))
  WITH CHECK (user_id = auth.uid() OR public.current_app_role() IN ('operations', 'admin'));

-- 4. Per-document verification workflow statuses & remarks
ALTER TABLE public.vendor_documents
  ADD COLUMN IF NOT EXISTS document_status text NOT NULL DEFAULT 'uploaded',
  ADD COLUMN IF NOT EXISTS review_remark text,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'vendor_documents_document_status_check'
  ) THEN
    ALTER TABLE public.vendor_documents DROP CONSTRAINT vendor_documents_document_status_check;
  END IF;
  ALTER TABLE public.vendor_documents
    ADD CONSTRAINT vendor_documents_document_status_check
    CHECK (document_status IN ('uploaded', 'under_review', 'verified', 'rejected'));
END $$;

UPDATE public.vendor_documents
SET document_status = CASE
  WHEN verification_status = 'verified' THEN 'verified'
  WHEN verification_status IN ('rejected', 'changes_required') THEN 'rejected'
  WHEN verification_status = 'under_review' THEN 'under_review'
  ELSE 'uploaded'
END
WHERE document_status = 'uploaded'
  AND verification_status IN ('verified', 'rejected', 'changes_required', 'under_review');

-- 5. Separate Razorpay Payment Links support on vendor_subscription_payments
ALTER TABLE public.vendor_subscription_payments
  ADD COLUMN IF NOT EXISTS payment_reference text,
  ADD COLUMN IF NOT EXISTS payment_link_id text,
  ADD COLUMN IF NOT EXISTS payment_link_url text,
  ADD COLUMN IF NOT EXISTS sent_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS failure_reason text;

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.vendor_subscription_payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.vendor_subscription_payments DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE public.vendor_subscription_payments
    ADD CONSTRAINT vendor_subscription_payments_status_check
    CHECK (status IN ('created', 'pending', 'paid', 'failed', 'expired', 'cancelled', 'refunded'));
END $$;

CREATE INDEX IF NOT EXISTS idx_vendor_subscription_payments_link_id
  ON public.vendor_subscription_payments (payment_link_id)
  WHERE payment_link_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_vendor_subscription_payments_vendor_status
  ON public.vendor_subscription_payments (vendor_id, status, created_at DESC);

-- 6. Product Catalogue HSN Code & GST Rate (%)
ALTER TABLE public.vendor_menu_items
  ADD COLUMN IF NOT EXISTS hsn_code text,
  ADD COLUMN IF NOT EXISTS gst_rate numeric(5,2);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_vendor_menu_items_gst_rate_range'
  ) THEN
    ALTER TABLE public.vendor_menu_items DROP CONSTRAINT chk_vendor_menu_items_gst_rate_range;
  END IF;
  ALTER TABLE public.vendor_menu_items
    ADD CONSTRAINT chk_vendor_menu_items_gst_rate_range
    CHECK (gst_rate IS NULL OR (gst_rate >= 0 AND gst_rate <= 100));
END $$;

COMMENT ON COLUMN public.vendor_menu_items.hsn_code IS 'Product HSN/SAC code stored as text. Mandatory for GST-registered vendors.';
COMMENT ON COLUMN public.vendor_menu_items.gst_rate IS 'Product GST rate (%). Allows explicit 0. Null when omitted by GST-unregistered vendors.';

-- 7. Update review_vendor_and_notify:
--    For p0_connect: unchanged behavior.
--    For subscription vendors: Verification moves to verified_awaiting_payment and DOES NOT auto-activate or open store.
CREATE OR REPLACE FUNCTION public.review_vendor_and_notify(target_vendor uuid, decision text, review_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  owner uuid;
  creator uuid;
  vendor_kind_value text;
  verified boolean;
  cancelled_at timestamptz;
  current_onboarding text;
  is_already_active boolean;
  actor uuid := auth.uid();
BEGIN
  IF decision NOT IN ('verified','changes_required','rejected','under_review') THEN
    RAISE EXCEPTION 'Invalid decision';
  END IF;
  SELECT owner_id, p0_created_by, vendor_kind, p0_cancelled_at, onboarding_status
    INTO owner, creator, vendor_kind_value, cancelled_at, current_onboarding
  FROM public.vendors WHERE id=target_vendor FOR UPDATE;
  IF vendor_kind_value IS NULL THEN RAISE EXCEPTION 'Vendor not found'; END IF;

  IF vendor_kind_value='p0_connect' AND cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cancelled P0 vendors must be reactivated before review';
  END IF;

  IF vendor_kind_value='p0_connect' THEN
    IF NOT public.p0_actor_can(actor,'review') THEN RAISE EXCEPTION 'Not authorized to review P0 vendors'; END IF;
    IF creator=actor THEN RAISE EXCEPTION 'The P0 creator cannot approve their own vendor'; END IF;
    IF decision='verified' AND (
      NOT EXISTS (
        SELECT 1 FROM public.vendors v
        WHERE v.id=target_vendor AND v.latitude BETWEEN -90 AND 90 AND v.longitude BETWEEN -180 AND 180
          AND v.service_radius_km BETWEEN 0.5 AND 100
          AND v.whatsapp_number ~ '^\+[1-9][0-9]{7,14}$'
      )
      OR EXISTS (
        SELECT 1 FROM public.vendors v
        WHERE v.id=target_vendor AND v.p0_fssai_required
          AND NOT EXISTS (
            SELECT 1 FROM public.vendor_documents d
            WHERE d.vendor_id=v.id AND d.document_type='food_certificate'
              AND d.document_number IS NOT NULL AND d.storage_path IS NOT NULL
              AND d.expiry_date>=current_date
          )
      )
    ) THEN RAISE EXCEPTION 'P0 vendor needs valid coordinates, WhatsApp and any required current FSSAI certificate'; END IF;

    verified := decision='verified';
    UPDATE public.vendors
    SET verification_status=decision::public.verification_status,
        operational_status=(CASE WHEN verified THEN 'active' ELSE 'inactive' END)::public.operational_status,
        marketplace_visible=verified,
        connect_enabled=verified,
        store_open_today=CASE WHEN verified THEN store_open_today ELSE false END,
        updated_at=now()
    WHERE id=target_vendor;
  ELSE
    IF public.current_app_role() NOT IN ('operations','admin') THEN
      RAISE EXCEPTION 'Not authorized';
    END IF;
    verified := decision='verified';
    is_already_active := current_onboarding IN ('live', 'active');

    UPDATE public.vendors
    SET verification_status=decision::public.verification_status,
        onboarding_status=CASE
          WHEN decision='verified' THEN
            CASE WHEN current_onboarding IN ('live','active','payment_confirmed','payment_confirmed_awaiting_activation','payment_link_sent')
                 THEN current_onboarding ELSE 'verified_awaiting_payment' END
          WHEN decision='under_review' THEN
            CASE WHEN is_already_active THEN current_onboarding ELSE 'under_review' END
          ELSE
            CASE WHEN is_already_active THEN current_onboarding ELSE 'correction_required' END
        END,
        operational_status=(CASE WHEN verified AND is_already_active THEN 'active' ELSE 'inactive' END)::public.operational_status,
        marketplace_visible=(verified AND is_already_active),
        store_open_today=CASE WHEN verified AND is_already_active THEN store_open_today ELSE false END,
        updated_at=now()
    WHERE id=target_vendor;
  END IF;

  IF owner IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id,kind,title,body,entity_type,entity_id)
    VALUES(owner,'vendor_verification',
      CASE WHEN verified THEN 'Vendor verification complete' ELSE 'Verification update' END,
      CASE
        WHEN verified AND vendor_kind_value='p0_connect' THEN 'Your store is approved. Open for the day and publish products.'
        WHEN verified AND current_onboarding IN ('live','active') THEN 'Your updated vendor verification has been approved.'
        WHEN verified THEN 'Your documents are verified. Operations will now send your subscription payment link.'
        ELSE coalesce(review_note,'Review the Operations decision and update the requested information.')
      END,
      'vendor',target_vendor::text);
  END IF;
  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  VALUES(actor,public.current_app_role(),'vendor_verification','vendor',target_vendor::text,
    jsonb_build_object('decision',decision,'note',review_note,'vendor_kind',vendor_kind_value));
END
$function$;

-- 8. Individual Document Verification RPC
CREATE OR REPLACE FUNCTION public.review_vendor_document(target_document uuid, new_status text, remark text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  v_id uuid;
  doc_type text;
  v_owner uuid;
BEGIN
  IF public.current_app_role() NOT IN ('operations','admin') THEN
    RAISE EXCEPTION 'Only Operations or Admin can review documents';
  END IF;
  IF new_status NOT IN ('uploaded','under_review','verified','rejected') THEN
    RAISE EXCEPTION 'Invalid document status';
  END IF;
  IF new_status = 'rejected' AND length(trim(coalesce(remark,''))) < 3 THEN
    RAISE EXCEPTION 'Rejection remarks are required';
  END IF;

  SELECT vendor_id, document_type INTO v_id, doc_type
  FROM public.vendor_documents WHERE id = target_document FOR UPDATE;
  IF v_id IS NULL THEN RAISE EXCEPTION 'Document not found'; END IF;

  UPDATE public.vendor_documents
  SET document_status = new_status,
      verification_status = (CASE
        WHEN new_status = 'verified' THEN 'verified'
        WHEN new_status = 'rejected' THEN 'rejected'
        WHEN new_status = 'under_review' THEN 'under_review'
        ELSE 'submitted'
      END)::public.verification_status,
      review_remark = remark,
      reviewed_by = actor,
      reviewed_at = now(),
      updated_at = now()
  WHERE id = target_document;

  IF new_status = 'rejected' THEN
    UPDATE public.vendors
    SET verification_status = CASE WHEN onboarding_status IN ('live','active') THEN verification_status ELSE 'changes_required'::public.verification_status END,
        onboarding_status = CASE WHEN onboarding_status IN ('live','active') THEN onboarding_status ELSE 'correction_required' END,
        updated_at = now()
    WHERE id = v_id;

    SELECT owner_id INTO v_owner FROM public.vendors WHERE id = v_id;
    IF v_owner IS NOT NULL THEN
      INSERT INTO public.notifications(recipient_id,kind,title,body,entity_type,entity_id)
      VALUES(v_owner,'vendor_verification','Document correction required',
        format('Document (%s) requires correction: %s', doc_type, remark), 'vendor', v_id::text);
    END IF;
  END IF;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  VALUES(actor,public.current_app_role(),'vendor_document_review','vendor',v_id::text,
    jsonb_build_object('document_id',target_document,'document_type',doc_type,'status',new_status,'remark',remark));
END
$function$;

-- 9. Admin Special-Case Review RPC (Vendor Type = Other, Shared / Third-party premises)
CREATE OR REPLACE FUNCTION public.admin_review_vendor_special_case(target_vendor uuid, decision text, note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  v_owner uuid;
BEGIN
  IF public.current_app_role() <> 'admin' THEN
    RAISE EXCEPTION 'Only Super Admin can complete special-case Admin review';
  END IF;
  IF decision NOT IN ('approved','rejected') THEN
    RAISE EXCEPTION 'Invalid Admin review decision';
  END IF;

  UPDATE public.vendors
  SET admin_review_status = decision,
      updated_at = now()
  WHERE id = target_vendor
  RETURNING owner_id INTO v_owner;

  IF NOT FOUND THEN RAISE EXCEPTION 'Vendor not found'; END IF;

  UPDATE public.vendor_compliance_profiles
  SET admin_review_status = decision,
      admin_reviewed_by = actor,
      admin_reviewed_at = now(),
      admin_review_note = note,
      updated_at = now()
  WHERE vendor_id = target_vendor;

  IF v_owner IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id,kind,title,body,entity_type,entity_id)
    VALUES(v_owner,'vendor_verification',
      CASE WHEN decision='approved' THEN 'Admin compliance review approved' ELSE 'Admin compliance review rejected' END,
      coalesce(note, CASE WHEN decision='approved' THEN 'Admin approved your business classification / premises.' ELSE 'Admin rejected your special-case application.' END),
      'vendor',target_vendor::text);
  END IF;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  VALUES(actor,'admin','admin_special_case_review','vendor',target_vendor::text,
    jsonb_build_object('decision',decision,'note',note));
END
$function$;

-- 10. Final Operations Activation RPC (enforces verification + agreements + Admin review + paid subscription)
CREATE OR REPLACE FUNCTION public.activate_verified_paid_vendor(target_vendor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  v_rec record;
  has_paid boolean := false;
  has_rejected_doc boolean := false;
  is_taster boolean := false;
BEGIN
  IF public.current_app_role() NOT IN ('operations','admin') THEN
    RAISE EXCEPTION 'Only Operations or Admin can activate vendors';
  END IF;

  SELECT v.id, v.owner_id, v.name, v.verification_status, v.terms_accepted,
         v.admin_review_required, v.admin_review_status, vp.code AS plan_code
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

  UPDATE public.vendors
  SET operational_status = 'active'::public.operational_status,
      marketplace_visible = true,
      onboarding_status = 'active',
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
    jsonb_build_object('vendor_name',v_rec.name,'activated_at',now()));
END
$function$;

-- 11. Database triggers to prevent bypassing Activation & Catalogue GST gates via direct API/SQL writes
CREATE OR REPLACE FUNCTION public.enforce_vendor_activation_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW.vendor_kind = 'subscription' THEN
    IF (NEW.operational_status = 'active' OR NEW.marketplace_visible IS TRUE OR NEW.store_open_today IS TRUE)
       AND coalesce(NEW.onboarding_status, '') NOT IN ('active', 'live') THEN
      RAISE EXCEPTION 'Store cannot be activated, made visible, or opened until Operations completes final activation.';
    END IF;
    IF NEW.store_open_today IS TRUE AND NEW.verification_status <> 'verified' THEN
      RAISE EXCEPTION 'Store cannot be opened until verification is approved.';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_enforce_vendor_activation_gate ON public.vendors;
CREATE TRIGGER trg_enforce_vendor_activation_gate
  BEFORE UPDATE ON public.vendors
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_vendor_activation_gate();

CREATE OR REPLACE FUNCTION public.enforce_vendor_product_publish_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_rec record;
  v_gst_registered boolean := false;
  v_needs_gst_check boolean := false;
BEGIN
  SELECT v.vendor_kind, v.verification_status, v.operational_status, v.onboarding_status, v.gst_registered,
         vcp.gst_registered AS profile_gst_registered
  INTO v_rec
  FROM public.vendors v
  LEFT JOIN public.vendor_compliance_profiles vcp ON vcp.vendor_id = v.id
  WHERE v.id = NEW.vendor_id;

  IF FOUND AND v_rec.vendor_kind = 'subscription' THEN
    IF NEW.active IS TRUE AND (
      v_rec.verification_status <> 'verified'
      OR v_rec.operational_status <> 'active'
      OR coalesce(v_rec.onboarding_status, '') NOT IN ('active', 'live')
    ) THEN
      RAISE EXCEPTION 'Products can only be saved as unpublished drafts until Operations activates your store.';
    END IF;

    v_gst_registered := coalesce(v_rec.profile_gst_registered, v_rec.gst_registered, false);
    IF v_gst_registered IS TRUE THEN
      IF TG_OP = 'INSERT' THEN
        v_needs_gst_check := true;
      ELSIF TG_OP = 'UPDATE' THEN
        v_needs_gst_check := (
          NEW.hsn_code IS DISTINCT FROM OLD.hsn_code
          OR NEW.gst_rate IS DISTINCT FROM OLD.gst_rate
          OR (NEW.active IS TRUE AND OLD.active IS DISTINCT FROM TRUE)
          OR NEW.name IS DISTINCT FROM OLD.name
          OR NEW.vendor_base_price IS DISTINCT FROM OLD.vendor_base_price
        );
      END IF;

      IF v_needs_gst_check AND (length(trim(coalesce(NEW.hsn_code, ''))) = 0 OR NEW.gst_rate IS NULL) THEN
        RAISE EXCEPTION 'HSN Code and GST Rate (%%) are mandatory for GST-registered vendors.';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_enforce_vendor_product_publish_gate ON public.vendor_menu_items;
CREATE TRIGGER trg_enforce_vendor_product_publish_gate
  BEFORE INSERT OR UPDATE ON public.vendor_menu_items
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_vendor_product_publish_gate();

NOTIFY pgrst, 'reload schema';
