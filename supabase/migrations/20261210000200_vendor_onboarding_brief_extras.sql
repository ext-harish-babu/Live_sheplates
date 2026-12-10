-- 20261210000200_vendor_onboarding_brief_extras.sql
-- Non-destructive migration for additional Vendor Onboarding Brief compliance requirements:
-- 1) Separate Authorised Representative contact details
-- 2) Actual GST Supply Classification (Goods vs Restaurant/Food Services vs Mixed)
-- 3) Premises activity confirmation & address/FSSAI consistency attestation
-- 4) Confidential document retention & secure deletion / purge policy

ALTER TABLE public.vendor_compliance_profiles
  ADD COLUMN IF NOT EXISTS authorised_rep_mobile text,
  ADD COLUMN IF NOT EXISTS authorised_rep_email text,
  ADD COLUMN IF NOT EXISTS gst_supply_type text,
  ADD COLUMN IF NOT EXISTS premises_activity_permitted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS address_fssai_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS retention_policy_version text NOT NULL DEFAULT '1.0';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'vendor_compliance_profiles_gst_supply_type_check'
  ) THEN
    ALTER TABLE public.vendor_compliance_profiles DROP CONSTRAINT vendor_compliance_profiles_gst_supply_type_check;
  END IF;
  ALTER TABLE public.vendor_compliance_profiles
    ADD CONSTRAINT vendor_compliance_profiles_gst_supply_type_check
    CHECK (gst_supply_type IS NULL OR gst_supply_type IN ('goods', 'restaurant_services', 'mixed'));
END $$;

-- Retention & purge metadata on vendor_documents
ALTER TABLE public.vendor_documents
  ADD COLUMN IF NOT EXISTS retention_category text,
  ADD COLUMN IF NOT EXISTS retention_until timestamptz,
  ADD COLUMN IF NOT EXISTS purged_at timestamptz;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'vendor_documents_retention_category_check'
  ) THEN
    ALTER TABLE public.vendor_documents DROP CONSTRAINT vendor_documents_retention_category_check;
  END IF;
  ALTER TABLE public.vendor_documents
    ADD CONSTRAINT vendor_documents_retention_category_check
    CHECK (
      retention_category IS NULL OR retention_category IN (
        'tax_statutory',
        'kyc_identity',
        'bank_payout',
        'general_compliance'
      )
    );
END $$;

-- Automatically assign retention classification & statutory retention window on document insert
CREATE OR REPLACE FUNCTION public.assign_vendor_document_retention()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW.retention_category IS NULL THEN
    NEW.retention_category := CASE
      WHEN NEW.document_type IN ('pan', 'business_details') THEN 'tax_statutory'
      WHEN NEW.document_type IN ('government_id', 'rep_authorisation') THEN 'kyc_identity'
      WHEN NEW.document_type = 'bank_details' THEN 'bank_payout'
      ELSE 'general_compliance'
    END;
  END IF;

  IF NEW.retention_until IS NULL THEN
    NEW.retention_until := CASE
      WHEN NEW.retention_category IN ('tax_statutory', 'bank_payout') THEN now() + interval '8 years'
      WHEN NEW.retention_category = 'kyc_identity' THEN now() + interval '5 years'
      ELSE now() + interval '5 years'
    END;
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_assign_vendor_document_retention ON public.vendor_documents;
CREATE TRIGGER trg_assign_vendor_document_retention
  BEFORE INSERT ON public.vendor_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_vendor_document_retention();

-- Backfill retention metadata on existing rows non-destructively
UPDATE public.vendor_documents
SET
  retention_category = CASE
    WHEN document_type IN ('pan', 'business_details') THEN 'tax_statutory'
    WHEN document_type IN ('government_id', 'rep_authorisation') THEN 'kyc_identity'
    WHEN document_type = 'bank_details' THEN 'bank_payout'
    ELSE 'general_compliance'
  END,
  retention_until = coalesce(created_at, now()) + CASE
    WHEN document_type IN ('pan', 'business_details', 'bank_details') THEN interval '8 years'
    ELSE interval '5 years'
  END
WHERE retention_category IS NULL OR retention_until IS NULL;

-- Secure retention purge / redaction RPC for expired or explicitly requested closed/rejected vendor records
CREATE OR REPLACE FUNCTION public.purge_expired_vendor_compliance_records(target_vendor uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  redacted_count integer := 0;
BEGIN
  IF actor IS NOT NULL AND public.current_app_role() NOT IN ('admin', 'operations') THEN
    RAISE EXCEPTION 'Only Admin or Operations can run compliance retention purge';
  END IF;

  WITH updated_rows AS (
    UPDATE public.vendor_documents d
    SET document_number = NULL,
        metadata = jsonb_set(coalesce(d.metadata, '{}'::jsonb), '{purged}', 'true'::jsonb, true),
        purged_at = now(),
        updated_at = now()
    FROM public.vendors v
    WHERE v.id = d.vendor_id
      AND d.purged_at IS NULL
      AND d.document_type IN ('pan', 'government_id', 'bank_details', 'address_proof')
      AND (
        (target_vendor IS NOT NULL AND d.vendor_id = target_vendor AND v.verification_status = 'rejected')
        OR (d.retention_until IS NOT NULL AND d.retention_until <= now())
      )
    RETURNING d.id
  )
  SELECT count(*) INTO redacted_count FROM updated_rows;

  IF actor IS NOT NULL AND redacted_count > 0 THEN
    INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, after_data)
    VALUES(
      actor,
      public.current_app_role(),
      'compliance_retention_purge',
      'vendor',
      coalesce(target_vendor::text, 'batch'),
      jsonb_build_object('redacted_documents', redacted_count, 'purged_at', now())
    );
  END IF;

  RETURN redacted_count;
END
$function$;

-- Enhanced Admin special-case review RPC: enforces shared/third-party premises activity confirmation
CREATE OR REPLACE FUNCTION public.admin_review_vendor_special_case(
  target_vendor uuid,
  decision text,
  note text DEFAULT NULL,
  activity_permitted boolean DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  v_owner uuid;
  v_ownership text;
  v_type text;
BEGIN
  IF public.current_app_role() <> 'admin' THEN
    RAISE EXCEPTION 'Only Super Admin can complete special-case Admin review';
  END IF;
  IF decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid Admin review decision';
  END IF;

  SELECT v.owner_id, v.vendor_type, vcp.premises_ownership
  INTO v_owner, v_type, v_ownership
  FROM public.vendors v
  LEFT JOIN public.vendor_compliance_profiles vcp ON vcp.vendor_id = v.id
  WHERE v.id = target_vendor
  FOR UPDATE OF v;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vendor not found';
  END IF;

  IF decision = 'approved'
     AND v_ownership = 'Other / Third-party or Shared Premises'
     AND activity_permitted IS NOT TRUE THEN
    RAISE EXCEPTION 'Confirm that business/food activities are permitted at the shared or third-party premises before approving';
  END IF;

  UPDATE public.vendors
  SET admin_review_status = decision,
      updated_at = now()
  WHERE id = target_vendor;

  UPDATE public.vendor_compliance_profiles
  SET admin_review_status = decision,
      premises_activity_permitted = CASE
        WHEN decision = 'approved' AND activity_permitted IS TRUE THEN true
        WHEN decision = 'rejected' THEN false
        ELSE premises_activity_permitted
      END,
      admin_reviewed_by = actor,
      admin_reviewed_at = now(),
      admin_review_note = note,
      updated_at = now()
  WHERE vendor_id = target_vendor;

  IF v_owner IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id, kind, title, body, entity_type, entity_id)
    VALUES(
      v_owner,
      'vendor_verification',
      CASE WHEN decision = 'approved' THEN 'Admin compliance review approved' ELSE 'Admin compliance review rejected' END,
      coalesce(note, CASE WHEN decision = 'approved' THEN 'Admin approved your business classification / premises.' ELSE 'Admin rejected your special-case application.' END),
      'vendor',
      target_vendor::text
    );
  END IF;

  INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES(
    actor,
    'admin',
    'admin_special_case_review',
    'vendor',
    target_vendor::text,
    jsonb_build_object(
      'decision', decision,
      'note', note,
      'vendor_type', v_type,
      'premises_ownership', v_ownership,
      'premises_activity_permitted', coalesce(activity_permitted, false)
    )
  );
END
$function$;

NOTIFY pgrst, 'reload schema';
