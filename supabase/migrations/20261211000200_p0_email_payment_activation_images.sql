-- P0 Connect Vendors: mandatory Business Email, Payment & Activation workflow, and 4 independent optional images.

BEGIN;

ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS p0_business_email text,
  ADD COLUMN IF NOT EXISTS business_image_url text,
  ADD COLUMN IF NOT EXISTS product_image_url text,
  ADD COLUMN IF NOT EXISTS p0_payment_status text NOT NULL DEFAULT 'awaiting_payment',
  ADD COLUMN IF NOT EXISTS p0_payment_plan_code text NOT NULL DEFAULT 'taster',
  ADD COLUMN IF NOT EXISTS p0_payment_link_id text,
  ADD COLUMN IF NOT EXISTS p0_payment_link_url text,
  ADD COLUMN IF NOT EXISTS p0_payment_reference text,
  ADD COLUMN IF NOT EXISTS p0_payment_id text,
  ADD COLUMN IF NOT EXISTS p0_payment_amount_inr numeric(10,2),
  ADD COLUMN IF NOT EXISTS p0_payment_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS p0_paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS p0_payment_failure_reason text,
  ADD COLUMN IF NOT EXISTS p0_activated_at timestamptz,
  ADD COLUMN IF NOT EXISTS p0_activated_by uuid REFERENCES public.profiles(id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'vendors_p0_payment_status_check'
      AND conrelid = 'public.vendors'::regclass
  ) THEN
    ALTER TABLE public.vendors
      ADD CONSTRAINT vendors_p0_payment_status_check
      CHECK (p0_payment_status IN ('awaiting_payment', 'payment_link_sent', 'paid', 'failed'));
  END IF;
END
$$;

-- Preserve all previously approved and active P0 Connect vendors without disruption.
UPDATE public.vendors
SET p0_payment_status = 'paid',
    p0_activated_at = coalesce(p0_activated_at, updated_at, created_at)
WHERE vendor_kind = 'p0_connect'
  AND verification_status = 'verified'
  AND operational_status = 'active'
  AND p0_cancelled_at IS NULL
  AND p0_payment_status = 'awaiting_payment';

CREATE TABLE IF NOT EXISTS public.p0_vendor_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES public.vendors(id) ON DELETE CASCADE,
  plan_code text NOT NULL DEFAULT 'taster',
  payment_reference text NOT NULL UNIQUE,
  razorpay_order_id text,
  payment_link_id text UNIQUE,
  payment_link_url text,
  razorpay_payment_id text,
  sent_to_email text NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  base_amount_inr numeric(10,2) NOT NULL CHECK (base_amount_inr > 0),
  gst_percent numeric(5,2) NOT NULL DEFAULT 18,
  gst_amount_inr numeric(10,2) NOT NULL DEFAULT 0,
  total_amount_inr numeric(10,2) NOT NULL CHECK (total_amount_inr > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('created', 'pending', 'paid', 'failed', 'expired', 'cancelled')),
  failure_reason text,
  sent_by uuid REFERENCES public.profiles(id),
  sent_at timestamptz,
  paid_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_p0_vendor_payments_vendor ON public.p0_vendor_payments(vendor_id, created_at DESC);

ALTER TABLE public.p0_vendor_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.p0_vendor_payments FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.p0_vendor_payments TO service_role;

INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES ('p0-shop-images', 'p0-shop-images', true, 10485760, ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE
SET public=true, file_size_limit=10485760, allowed_mime_types=ARRAY['image/png', 'image/jpeg', 'image/webp'];

DROP FUNCTION IF EXISTS public.p0_create_vendor(uuid,text,text,text,text,text,double precision,double precision,numeric,text,text,text,boolean,text,jsonb);
DROP FUNCTION IF EXISTS public.p0_create_vendor(uuid,text,text,text,text,text,double precision,double precision,numeric,text,text,text,boolean,text,jsonb,text);

CREATE OR REPLACE FUNCTION public.p0_create_vendor(
  p_actor uuid,
  p_name text,
  p_category text,
  p_description text,
  p_locality text,
  p_address text,
  p_latitude double precision,
  p_longitude double precision,
  p_service_radius_km numeric,
  p_contact_name text,
  p_contact_phone text,
  p_whatsapp_number text,
  p_fssai_required boolean DEFAULT false,
  p_logo_url text DEFAULT NULL,
  p_operating_hours jsonb DEFAULT NULL,
  p_banner_url text DEFAULT NULL,
  p_business_email text DEFAULT NULL,
  p_business_image_url text DEFAULT NULL,
  p_product_image_url text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  created_vendor uuid;
  duration_hours numeric;
  normalized_email text := lower(trim(coalesce(p_business_email, '')));
BEGIN
  IF NOT public.p0_actor_can(p_actor,'create') THEN
    RAISE EXCEPTION 'Not authorized to create P0 vendors';
  END IF;
  IF coalesce(trim(p_name),'')='' OR coalesce(trim(p_category),'')='' OR coalesce(trim(p_locality),'')='' THEN
    RAISE EXCEPTION 'Business name, category and locality are required';
  END IF;
  IF normalized_email='' OR normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' THEN
    RAISE EXCEPTION 'A valid business email address is required';
  END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL OR p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180 THEN
    RAISE EXCEPTION 'Valid vendor coordinates are required';
  END IF;
  IF p_service_radius_km IS NULL OR p_service_radius_km NOT BETWEEN 0.5 AND 100 THEN
    RAISE EXCEPTION 'Service radius must be between 0.5 and 100 km';
  END IF;
  IF coalesce(trim(p_contact_name),'')='' OR coalesce(trim(p_contact_phone),'')='' THEN
    RAISE EXCEPTION 'P0 contact name and phone are required';
  END IF;
  IF p_whatsapp_number !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'WhatsApp number must be normalized to international format';
  END IF;
  BEGIN
    duration_hours := (p_operating_hours->>'duration_hours')::numeric;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Operating duration must be between 1 and 24 hours';
  END;
  IF duration_hours IS NULL OR duration_hours NOT BETWEEN 1 AND 24 THEN
    RAISE EXCEPTION 'Operating duration must be between 1 and 24 hours';
  END IF;

  INSERT INTO public.vendors(
    owner_id,plan_id,vendor_kind,p0_created_by,p0_contact_name,p0_contact_phone,p0_business_email,p0_fssai_required,
    name,category,description,locality,address,latitude,longitude,service_radius_km,
    verification_status,operational_status,marketplace_visible,connect_enabled,p0_payment_status,
    whatsapp_number,logo_url,banner_url,business_image_url,product_image_url,
    operating_hours,delivery_enabled,pickup_enabled,store_open_today
  )
  VALUES (
    NULL,NULL,'p0_connect',p_actor,trim(p_contact_name),trim(p_contact_phone),normalized_email,coalesce(p_fssai_required,false),
    trim(p_name),trim(p_category),nullif(trim(p_description),''),trim(p_locality),nullif(trim(p_address),''),
    p_latitude,p_longitude,p_service_radius_km,'submitted','inactive',false,false,'awaiting_payment',
    p_whatsapp_number,nullif(trim(p_logo_url),''),nullif(trim(p_banner_url),''),
    nullif(trim(p_business_image_url),''),nullif(trim(p_product_image_url),''),
    jsonb_build_object('duration_hours',duration_hours),false,true,false
  )
  RETURNING id INTO created_vendor;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  SELECT p_actor,profile.role,'p0_vendor_created','vendor',created_vendor::text,
    jsonb_build_object(
      'vendor_kind','p0_connect',
      'verification_status','submitted',
      'operational_status','inactive',
      'marketplace_visible',false,
      'p0_payment_status','awaiting_payment',
      'p0_business_email',normalized_email,
      'has_logo',nullif(trim(p_logo_url),'') IS NOT NULL,
      'has_cover',nullif(trim(p_banner_url),'') IS NOT NULL,
      'has_business_image',nullif(trim(p_business_image_url),'') IS NOT NULL,
      'has_product_image',nullif(trim(p_product_image_url),'') IS NOT NULL
    )
  FROM public.profiles AS profile WHERE profile.id=p_actor;
  RETURN created_vendor;
END
$function$;

DROP FUNCTION IF EXISTS public.p0_update_vendor_images(uuid,uuid,text,text,boolean,boolean);

CREATE OR REPLACE FUNCTION public.p0_update_vendor_images(
  p_actor uuid,
  p_vendor uuid,
  p_logo_url text DEFAULT NULL,
  p_banner_url text DEFAULT NULL,
  p_clear_logo boolean DEFAULT false,
  p_clear_banner boolean DEFAULT false,
  p_business_image_url text DEFAULT NULL,
  p_product_image_url text DEFAULT NULL,
  p_clear_business_image boolean DEFAULT false,
  p_clear_product_image boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  vendor_row public.vendors;
  next_logo text;
  next_banner text;
  next_business text;
  next_product text;
BEGIN
  IF NOT (public.p0_actor_can(p_actor,'create') OR public.p0_actor_can(p_actor,'review')) THEN
    RAISE EXCEPTION 'Not authorized to update P0 vendor images';
  END IF;

  SELECT * INTO vendor_row FROM public.vendors WHERE id=p_vendor FOR UPDATE;
  IF vendor_row.id IS NULL OR vendor_row.vendor_kind IS DISTINCT FROM 'p0_connect' THEN
    RAISE EXCEPTION 'P0 vendor not found';
  END IF;

  next_logo := CASE
    WHEN coalesce(p_clear_logo,false) THEN NULL
    WHEN nullif(trim(p_logo_url),'') IS NOT NULL THEN nullif(trim(p_logo_url),'')
    ELSE vendor_row.logo_url
  END;
  next_banner := CASE
    WHEN coalesce(p_clear_banner,false) THEN NULL
    WHEN nullif(trim(p_banner_url),'') IS NOT NULL THEN nullif(trim(p_banner_url),'')
    ELSE vendor_row.banner_url
  END;
  next_business := CASE
    WHEN coalesce(p_clear_business_image,false) THEN NULL
    WHEN nullif(trim(p_business_image_url),'') IS NOT NULL THEN nullif(trim(p_business_image_url),'')
    ELSE vendor_row.business_image_url
  END;
  next_product := CASE
    WHEN coalesce(p_clear_product_image,false) THEN NULL
    WHEN nullif(trim(p_product_image_url),'') IS NOT NULL THEN nullif(trim(p_product_image_url),'')
    ELSE vendor_row.product_image_url
  END;

  UPDATE public.vendors
  SET logo_url=next_logo,
      banner_url=next_banner,
      business_image_url=next_business,
      product_image_url=next_product,
      updated_at=now()
  WHERE id=p_vendor;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,before_data,after_data)
  SELECT p_actor,profile.role,'p0_vendor_images_updated','vendor',p_vendor::text,
    jsonb_build_object(
      'logo_url',vendor_row.logo_url,
      'banner_url',vendor_row.banner_url,
      'business_image_url',vendor_row.business_image_url,
      'product_image_url',vendor_row.product_image_url
    ),
    jsonb_build_object(
      'logo_url',next_logo,
      'banner_url',next_banner,
      'business_image_url',next_business,
      'product_image_url',next_product
    )
  FROM public.profiles AS profile WHERE profile.id=p_actor;

  RETURN jsonb_build_object(
    'id', p_vendor,
    'logo_url', next_logo,
    'banner_url', next_banner,
    'business_image_url', next_business,
    'product_image_url', next_product
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.p0_update_business_email(
  p_actor uuid,
  p_vendor uuid,
  p_email text
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  vendor_row public.vendors;
  normalized_email text := lower(trim(coalesce(p_email, '')));
BEGIN
  IF NOT (public.p0_actor_can(p_actor,'create') OR public.p0_actor_can(p_actor,'review')) THEN
    RAISE EXCEPTION 'Not authorized to update P0 business email';
  END IF;
  IF normalized_email='' OR normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' THEN
    RAISE EXCEPTION 'Enter a valid business email address';
  END IF;

  SELECT * INTO vendor_row FROM public.vendors WHERE id=p_vendor FOR UPDATE;
  IF vendor_row.id IS NULL OR vendor_row.vendor_kind IS DISTINCT FROM 'p0_connect' THEN
    RAISE EXCEPTION 'P0 vendor not found';
  END IF;

  UPDATE public.vendors
  SET p0_business_email=normalized_email,
      updated_at=now()
  WHERE id=p_vendor;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,before_data,after_data)
  SELECT p_actor,profile.role,'p0_vendor_email_updated','vendor',p_vendor::text,
    jsonb_build_object('p0_business_email',vendor_row.p0_business_email),
    jsonb_build_object('p0_business_email',normalized_email)
  FROM public.profiles AS profile WHERE profile.id=p_actor;

  RETURN normalized_email;
END
$function$;

-- Clicking Approve verifies the P0 vendor WITHOUT automatically activating or exposing them on Customer Marketplace.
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
  actor uuid := auth.uid();
  verified boolean;
  current_onboarding text;
  current_p0_payment_status text;
  current_operational public.operational_status;
  is_already_active boolean;
BEGIN
  IF decision NOT IN ('verified','under_review','changes_required','rejected') THEN
    RAISE EXCEPTION 'Invalid verification decision';
  END IF;

  SELECT owner_id,vendor_kind,p0_created_by,p0_cancelled_at,onboarding_status,p0_payment_status,operational_status
  INTO owner,vendor_kind_value,creator,cancelled_at,current_onboarding,current_p0_payment_status,current_operational
  FROM public.vendors WHERE id=target_vendor FOR UPDATE;

  IF vendor_kind_value IS NULL THEN RAISE EXCEPTION 'Vendor not found'; END IF;
  IF vendor_kind_value='p0_connect' AND cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cancelled P0 vendors must be reactivated before review';
  END IF;

  IF vendor_kind_value='p0_connect' THEN
    IF NOT public.p0_actor_can(actor,'review') THEN RAISE EXCEPTION 'Not authorized to review P0 vendors'; END IF;
    IF creator=actor AND public.current_app_role() IS DISTINCT FROM 'admin'::public.app_role THEN
      RAISE EXCEPTION 'The P0 creator cannot approve their own vendor';
    END IF;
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
        WHEN verified AND vendor_kind_value='p0_connect' THEN 'Your P0 Connect profile is verified. Complete the payment link sent to activate your listing.'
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

CREATE OR REPLACE FUNCTION public.p0_activate_vendor(p_actor uuid, p_vendor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  vendor_row public.vendors;
BEGIN
  IF NOT public.p0_actor_can(p_actor,'review') THEN
    RAISE EXCEPTION 'Not authorized to activate P0 vendors';
  END IF;

  SELECT * INTO vendor_row FROM public.vendors WHERE id=p_vendor FOR UPDATE;
  IF vendor_row.id IS NULL OR vendor_row.vendor_kind IS DISTINCT FROM 'p0_connect' THEN
    RAISE EXCEPTION 'P0 vendor not found';
  END IF;
  IF vendor_row.p0_cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cancelled P0 vendors must be reactivated before activation';
  END IF;
  IF vendor_row.verification_status <> 'verified' THEN
    RAISE EXCEPTION 'P0 vendor must be verified before activation';
  END IF;
  IF vendor_row.p0_payment_status IS DISTINCT FROM 'paid' THEN
    RAISE EXCEPTION 'Payment confirmation is required before activating this P0 vendor';
  END IF;
  IF vendor_row.latitude IS NULL OR vendor_row.longitude IS NULL
     OR vendor_row.latitude NOT BETWEEN -90 AND 90 OR vendor_row.longitude NOT BETWEEN -180 AND 180
     OR vendor_row.service_radius_km NOT BETWEEN 0.5 AND 100
     OR vendor_row.whatsapp_number !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'P0 vendor needs valid coordinates, radius and WhatsApp before activation';
  END IF;
  IF vendor_row.p0_fssai_required AND NOT EXISTS (
    SELECT 1 FROM public.vendor_documents d
    WHERE d.vendor_id=vendor_row.id AND d.document_type='food_certificate'
      AND d.document_number IS NOT NULL AND d.storage_path IS NOT NULL
      AND d.expiry_date>=current_date
  ) THEN
    RAISE EXCEPTION 'A current required FSSAI certificate is needed before activation';
  END IF;

  UPDATE public.vendors
  SET operational_status='active',
      marketplace_visible=true,
      connect_enabled=true,
      p0_activated_at=now(),
      p0_activated_by=p_actor,
      updated_at=now()
  WHERE id=p_vendor;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  SELECT p_actor,profile.role,'p0_vendor_activated','vendor',p_vendor::text,
    jsonb_build_object(
      'operational_status','active',
      'marketplace_visible',true,
      'connect_enabled',true,
      'p0_payment_status',vendor_row.p0_payment_status,
      'p0_payment_id',vendor_row.p0_payment_id
    )
  FROM public.profiles AS profile WHERE profile.id=p_actor;
END
$function$;

-- Reactivation must preserve the payment-before-activation gate if payment has not completed.
CREATE OR REPLACE FUNCTION public.p0_reactivate_vendor(p_actor uuid, p_vendor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  vendor_row public.vendors;
  prior_state jsonb;
  can_be_live boolean;
BEGIN
  IF NOT public.p0_actor_can(p_actor,'reactivate') THEN
    RAISE EXCEPTION 'Not authorized to reactivate P0 vendors';
  END IF;
  SELECT * INTO vendor_row
  FROM public.vendors AS vendor
  WHERE vendor.id=p_vendor AND vendor.vendor_kind='p0_connect' AND vendor.p0_cancelled_at IS NOT NULL
  FOR UPDATE;
  IF vendor_row.id IS NULL THEN RAISE EXCEPTION 'Cancelled P0 vendor not found'; END IF;
  prior_state := to_jsonb(vendor_row);

  IF vendor_row.verification_status<>'verified' OR vendor_row.latitude IS NULL OR vendor_row.longitude IS NULL
     OR vendor_row.latitude NOT BETWEEN -90 AND 90 OR vendor_row.longitude NOT BETWEEN -180 AND 180
     OR vendor_row.service_radius_km NOT BETWEEN 0.5 AND 100
     OR vendor_row.whatsapp_number !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'Vendor must remain verified and have valid location and contact details';
  END IF;
  IF vendor_row.p0_fssai_required AND NOT EXISTS (
    SELECT 1 FROM public.vendor_documents document
    WHERE document.vendor_id=vendor_row.id AND document.document_type='food_certificate'
      AND document.document_number IS NOT NULL AND document.storage_path IS NOT NULL
      AND document.expiry_date>=current_date
  ) THEN
    RAISE EXCEPTION 'A current required FSSAI certificate is needed before reactivation';
  END IF;

  can_be_live := vendor_row.p0_payment_status='paid';

  UPDATE public.vendors
  SET operational_status=(CASE WHEN can_be_live THEN 'active' ELSE 'inactive' END)::public.operational_status,
      marketplace_visible=can_be_live,
      p0_cancelled_at=NULL,
      connect_enabled=can_be_live,
      updated_at=now()
  WHERE id=p_vendor;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,before_data,after_data)
  SELECT p_actor,profile.role,'p0_vendor_reactivated','vendor',p_vendor::text,prior_state,
    jsonb_build_object(
      'operational_status',CASE WHEN can_be_live THEN 'active' ELSE 'inactive' END,
      'marketplace_visible',can_be_live,
      'p0_cancelled_at',NULL
    )
  FROM public.profiles AS profile WHERE profile.id=p_actor;
END
$function$;

REVOKE ALL ON FUNCTION public.p0_create_vendor(uuid,text,text,text,text,text,double precision,double precision,numeric,text,text,text,boolean,text,jsonb,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p0_create_vendor(uuid,text,text,text,text,text,double precision,double precision,numeric,text,text,text,boolean,text,jsonb,text,text,text,text) TO service_role;

REVOKE ALL ON FUNCTION public.p0_update_vendor_images(uuid,uuid,text,text,boolean,boolean,text,text,boolean,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p0_update_vendor_images(uuid,uuid,text,text,boolean,boolean,text,text,boolean,boolean) TO service_role;

REVOKE ALL ON FUNCTION public.p0_update_business_email(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p0_update_business_email(uuid,uuid,text) TO service_role;

REVOKE ALL ON FUNCTION public.p0_activate_vendor(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p0_activate_vendor(uuid,uuid) TO service_role;

NOTIFY pgrst,'reload schema';

COMMIT;
