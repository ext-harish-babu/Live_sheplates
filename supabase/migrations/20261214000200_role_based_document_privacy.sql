-- Role-Based Document Privacy & Access Restrictions
-- Enforces verification-lifecycle access for Operations and full audited access for Super Admin.

BEGIN;

ALTER TABLE public.vendor_documents
  ADD COLUMN IF NOT EXISTS access_revoked_at timestamptz;

ALTER TABLE public.vendor_signatures
  ADD COLUMN IF NOT EXISTS access_revoked_at timestamptz;

ALTER TABLE public.vendor_signature_uploads
  ADD COLUMN IF NOT EXISTS access_revoked_at timestamptz;

-- Backfill revocation timestamp for previously verified documents and signed agreements.
UPDATE public.vendor_documents
SET access_revoked_at = coalesce(access_revoked_at, reviewed_at, updated_at, created_at, now())
WHERE document_status = 'verified' OR verification_status = 'verified';

UPDATE public.vendor_signatures
SET access_revoked_at = coalesce(access_revoked_at, signed_at, now());

UPDATE public.vendor_signature_uploads
SET access_revoked_at = coalesce(access_revoked_at, reviewed_at, now())
WHERE status = 'accepted';

-- Update individual subscription/onboarding document review RPC to revoke links immediately upon verification.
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
  normalized_remark text := nullif(trim(coalesce(remark, '')), '');
BEGIN
  IF public.current_app_role() NOT IN ('operations','admin') THEN
    RAISE EXCEPTION 'Only Operations or Admin can review documents';
  END IF;
  IF new_status NOT IN ('uploaded','under_review','verified','rejected') THEN
    RAISE EXCEPTION 'Invalid document status';
  END IF;
  IF new_status = 'rejected' AND length(coalesce(normalized_remark, '')) < 3 THEN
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
      review_remark = normalized_remark,
      reviewed_by = actor,
      reviewed_at = now(),
      access_revoked_at = CASE WHEN new_status = 'verified' THEN now() ELSE NULL END,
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
        format('Document (%s) requires correction: %s', doc_type, normalized_remark), 'vendor', v_id::text);
    END IF;
  END IF;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  VALUES(actor,public.current_app_role(),'vendor_document_review','vendor',v_id::text,
    jsonb_build_object(
      'document_id',target_document,
      'document_type',doc_type,
      'status',new_status,
      'remark',normalized_remark,
      'access_revoked',(new_status = 'verified')
    ));
END
$function$;

-- Update Taster (P0) individual document review RPC to revoke links immediately upon verification.
CREATE OR REPLACE FUNCTION public.p0_review_vendor_document(
  p_actor uuid,
  p_document uuid,
  p_status text,
  p_remark text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  doc_row public.vendor_documents;
  vendor_row public.vendors;
  normalized_remark text := nullif(trim(coalesce(p_remark, '')), '');
BEGIN
  IF NOT public.p0_actor_can(p_actor, 'review') THEN
    RAISE EXCEPTION 'Not authorized to review Taster vendor documents';
  END IF;
  IF p_status NOT IN ('uploaded', 'under_review', 'verified', 'rejected') THEN
    RAISE EXCEPTION 'Invalid document review status';
  END IF;
  IF p_status = 'rejected' AND length(coalesce(normalized_remark, '')) < 3 THEN
    RAISE EXCEPTION 'Rejection remarks are required (minimum 3 characters)';
  END IF;

  SELECT * INTO doc_row FROM public.vendor_documents WHERE id = p_document FOR UPDATE;
  IF doc_row.id IS NULL THEN
    RAISE EXCEPTION 'Compliance document not found';
  END IF;

  SELECT * INTO vendor_row FROM public.vendors WHERE id = doc_row.vendor_id FOR UPDATE;
  IF vendor_row.id IS NULL OR vendor_row.vendor_kind IS DISTINCT FROM 'p0_connect' THEN
    RAISE EXCEPTION 'Taster vendor record not found';
  END IF;
  IF vendor_row.p0_cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'Reactivate this Taster vendor before reviewing documents';
  END IF;

  UPDATE public.vendor_documents
  SET document_status = p_status,
      verification_status = (CASE
        WHEN p_status = 'verified' THEN 'verified'
        WHEN p_status = 'rejected' THEN 'rejected'
        WHEN p_status = 'under_review' THEN 'under_review'
        ELSE 'submitted'
      END)::public.verification_status,
      review_remark = normalized_remark,
      reviewed_by = p_actor,
      reviewed_at = now(),
      access_revoked_at = CASE WHEN p_status = 'verified' THEN now() ELSE NULL END,
      updated_at = now()
  WHERE id = p_document;

  IF p_status = 'rejected' AND vendor_row.operational_status <> 'active' THEN
    UPDATE public.vendors
    SET verification_status = 'changes_required'::public.verification_status,
        updated_at = now()
    WHERE id = vendor_row.id;
  ELSIF p_status = 'under_review' AND vendor_row.verification_status = 'submitted'::public.verification_status THEN
    UPDATE public.vendors
    SET verification_status = 'under_review'::public.verification_status,
        updated_at = now()
    WHERE id = vendor_row.id;
  END IF;

  INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, after_data)
  SELECT p_actor, profile.role, 'p0_vendor_document_review', 'vendor', vendor_row.id::text,
    jsonb_build_object(
      'document_id', p_document,
      'document_type', doc_row.document_type,
      'status', p_status,
      'remark', normalized_remark,
      'access_revoked', (p_status = 'verified')
    )
  FROM public.profiles AS profile WHERE profile.id = p_actor;
END
$function$;

REVOKE ALL ON FUNCTION public.p0_review_vendor_document(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p0_review_vendor_document(uuid, uuid, text, text) TO service_role;

-- Enforce that direct Supabase Storage reads by Operations are blocked once a document is verified or superseded.
DROP POLICY IF EXISTS vendor_certificate_read ON storage.objects;
CREATE POLICY vendor_certificate_read ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'vendor-certificates'
  AND (
    (storage.foldername(name))[1] = auth.uid()::text
    OR public.current_app_role() = 'admin'
    OR (
      public.current_app_role() = 'operations'
      AND (
        NOT EXISTS (
          SELECT 1 FROM public.vendors v
          WHERE v.id::text = (storage.foldername(name))[1] AND v.vendor_kind = 'p0_connect'
        )
        OR public.p0_current_actor_can('review')
        OR public.p0_current_actor_can('upload')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.vendor_documents d
        WHERE d.storage_path = name
          AND (
            d.document_status = 'verified'
            OR d.verification_status = 'verified'
            OR d.access_revoked_at IS NOT NULL
            OR EXISTS (
              SELECT 1 FROM public.vendor_documents newer
              WHERE newer.vendor_id = d.vendor_id
                AND newer.document_type = d.document_type
                AND newer.created_at > d.created_at
            )
          )
      )
    )
  )
);

DROP POLICY IF EXISTS signed_agreements_role_read ON storage.objects;
CREATE POLICY signed_agreements_role_read ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'signed-agreements'
  AND (
    public.current_app_role() = 'admin'
    OR EXISTS (
      SELECT 1 FROM public.vendor_signatures vs
      JOIN public.vendors v ON v.id = vs.vendor_id
      WHERE vs.signed_pdf_path = name AND v.owner_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.vendor_signature_uploads vsu
      JOIN public.vendors v ON v.id = vsu.vendor_id
      WHERE vsu.file_path = name AND v.owner_id = auth.uid()
    )
    OR (
      public.current_app_role() = 'operations'
      AND EXISTS (
        SELECT 1 FROM public.vendor_signature_uploads vsu
        WHERE vsu.file_path = name
          AND vsu.status = 'pending'
          AND vsu.access_revoked_at IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.vendor_signatures vs
        WHERE vs.signed_pdf_path = name
      )
    )
  )
);

CREATE OR REPLACE FUNCTION public.revoke_verified_vendor_document_access()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
BEGIN
  IF NEW.verification_status = 'verified'::public.verification_status
     AND OLD.verification_status IS DISTINCT FROM 'verified'::public.verification_status THEN
    UPDATE public.vendor_documents
    SET document_status = 'verified',
        verification_status = 'verified'::public.verification_status,
        access_revoked_at = coalesce(access_revoked_at, now()),
        reviewed_at = coalesce(reviewed_at, now()),
        updated_at = now()
    WHERE vendor_id = NEW.id
      AND coalesce(document_status, 'uploaded') <> 'rejected';

    UPDATE public.vendor_signatures
    SET access_revoked_at = coalesce(access_revoked_at, now())
    WHERE vendor_id = NEW.id;

    UPDATE public.vendor_signature_uploads
    SET access_revoked_at = coalesce(access_revoked_at, now())
    WHERE vendor_id = NEW.id
      AND status = 'accepted';
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_revoke_verified_vendor_doc_access ON public.vendors;
CREATE TRIGGER trg_revoke_verified_vendor_doc_access
AFTER UPDATE OF verification_status ON public.vendors
FOR EACH ROW
EXECUTE FUNCTION public.revoke_verified_vendor_document_access();

NOTIFY pgrst, 'reload schema';

COMMIT;
