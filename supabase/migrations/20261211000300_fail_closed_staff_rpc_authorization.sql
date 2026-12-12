BEGIN;

CREATE OR REPLACE FUNCTION public.current_app_role()
RETURNS public.app_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT coalesce(
    (
      SELECT CASE
        WHEN p.role IN ('operations', 'admin')
          AND NOT (coalesce(p.staff_active, true) AND public.staff_security_ok())
          THEN 'customer'::public.app_role
        ELSE p.role
      END
      FROM public.profiles p
      WHERE p.id = auth.uid()
    ),
    'customer'::public.app_role
  )
$function$;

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
  IF coalesce(auth.role(), '') <> 'service_role'
     AND (
       actor IS NULL
       OR public.current_app_role() NOT IN ('admin', 'operations')
     ) THEN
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

REVOKE ALL ON FUNCTION public.purge_expired_vendor_compliance_records(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purge_expired_vendor_compliance_records(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
