-- Remove bank_details (Bank Proof) from the mandatory approval checklist for Taster (p0_connect) vendors.
-- Existing bank_details documents remain preserved on historical vendor records.
BEGIN;

CREATE OR REPLACE FUNCTION public.review_vendor_and_notify(target_vendor uuid, decision text, review_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  owner uuid;
  vendor_kind_value text;
  creator uuid;
  cancelled_at timestamptz;
  fssai_required boolean;
  actor uuid := auth.uid();
  verified boolean;
  current_onboarding text;
  current_p0_payment_status text;
  current_operational public.operational_status;
  is_already_active boolean;
  unverified_mandatory_count integer;
BEGIN
  IF decision NOT IN ('verified','under_review','changes_required','rejected') THEN
    RAISE EXCEPTION 'Invalid verification decision';
  END IF;

  SELECT owner_id,vendor_kind,p0_created_by,p0_cancelled_at,coalesce(p0_fssai_required,false),onboarding_status,p0_payment_status,operational_status
  INTO owner,vendor_kind_value,creator,cancelled_at,fssai_required,current_onboarding,current_p0_payment_status,current_operational
  FROM public.vendors WHERE id=target_vendor FOR UPDATE;

  IF vendor_kind_value IS NULL THEN RAISE EXCEPTION 'Vendor not found'; END IF;
  IF vendor_kind_value='p0_connect' AND cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cancelled Taster vendors must be reactivated before review';
  END IF;

  IF vendor_kind_value='p0_connect' THEN
    IF NOT public.p0_actor_can(actor,'review') THEN RAISE EXCEPTION 'Not authorized to review Taster vendors'; END IF;
    IF creator=actor AND public.current_app_role() IS DISTINCT FROM 'admin'::public.app_role THEN
      RAISE EXCEPTION 'The Taster vendor creator cannot approve their own vendor';
    END IF;
    IF decision='verified' AND (
      NOT EXISTS (
        SELECT 1 FROM public.vendors v
        WHERE v.id=target_vendor AND v.latitude BETWEEN -90 AND 90 AND v.longitude BETWEEN -180 AND 180
          AND v.service_radius_km BETWEEN 0.5 AND 100
          AND v.whatsapp_number ~ '^\+[1-9][0-9]{7,14}$'
      )
      OR (fssai_required AND NOT EXISTS (
        SELECT 1 FROM public.vendor_documents d
        WHERE d.vendor_id=target_vendor AND d.document_type='food_certificate'
          AND d.document_number IS NOT NULL AND d.storage_path IS NOT NULL
          AND d.expiry_date>=current_date
      ))
    ) THEN RAISE EXCEPTION 'Taster vendor needs valid coordinates, WhatsApp and any required current FSSAI certificate'; END IF;

    IF decision='verified' THEN
      WITH latest_docs AS (
        SELECT DISTINCT ON (d.document_type)
          d.document_type,
          coalesce(d.document_status, CASE WHEN d.verification_status='verified' THEN 'verified' ELSE 'uploaded' END) AS effective_status,
          d.storage_path,
          d.document_number,
          d.expiry_date
        FROM public.vendor_documents d
        WHERE d.vendor_id = target_vendor
          AND d.document_type IN ('government_id', 'address_proof', 'food_certificate')
        ORDER BY d.document_type, d.created_at DESC
      ),
      required_types AS (
        SELECT unnest(
          CASE WHEN fssai_required
            THEN ARRAY['government_id', 'address_proof', 'food_certificate']
            ELSE ARRAY['government_id', 'address_proof']
          END
        ) AS doc_type
      )
      SELECT count(*) INTO unverified_mandatory_count
      FROM required_types rt
      LEFT JOIN latest_docs ld ON ld.document_type = rt.doc_type
      WHERE ld.document_type IS NULL
         OR ld.storage_path IS NULL
         OR ld.effective_status <> 'verified'
         OR (rt.doc_type = 'food_certificate' AND (ld.document_number IS NULL OR ld.expiry_date < current_date));

      IF coalesce(unverified_mandatory_count, 0) > 0 THEN
        RAISE EXCEPTION 'All mandatory compliance documents must be inspected and verified before approving this Taster vendor';
      END IF;
    END IF;

    verified := decision='verified';
    is_already_active := verified AND current_p0_payment_status='paid' AND current_operational='active';

    UPDATE public.vendors
    SET verification_status=decision::public.verification_status,
        operational_status=(CASE WHEN is_already_active THEN 'active' ELSE 'inactive' END)::public.operational_status,
        marketplace_visible=is_already_active,
        connect_enabled=is_already_active,
        store_open_today=CASE WHEN is_already_active THEN store_open_today ELSE false END,
        p0_payment_status=CASE
          WHEN verified AND current_p0_payment_status IN ('paid','payment_link_sent','failed') THEN current_p0_payment_status
          ELSE 'awaiting_payment'
        END,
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
        WHEN verified AND vendor_kind_value='p0_connect' THEN 'Your Taster vendor profile is verified. Complete the payment link sent to activate your listing.'
        WHEN verified AND current_onboarding IN ('live','active') THEN 'Your updated vendor verification has been approved.'
        WHEN verified THEN 'Your documents are verified. Operations will now send your subscription payment link.'
        ELSE coalesce(review_note,'Review the Operations decision and update the requested information.')
      END,
      'vendor',target_vendor::text);
  END IF;
  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  VALUES(actor,public.current_app_role(),'vendor_verification','vendor',target_vendor::text,
    jsonb_build_object(
      'decision',decision,
      'note',review_note,
      'vendor_kind',vendor_kind_value,
      'self_approved_by_admin',(creator=actor AND public.current_app_role()='admin'::public.app_role)
    ));
END
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
