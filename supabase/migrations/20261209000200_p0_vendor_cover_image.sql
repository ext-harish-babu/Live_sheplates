-- P0 Connect Vendors: optional Cover image (banner_url) support alongside Shop image (logo_url).

BEGIN;

ALTER TABLE public.vendors ADD COLUMN IF NOT EXISTS banner_url text;

INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES ('p0-shop-images', 'p0-shop-images', true, 10485760, ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE
SET public=true, file_size_limit=10485760, allowed_mime_types=ARRAY['image/png', 'image/jpeg', 'image/webp'];

DROP FUNCTION IF EXISTS public.p0_create_vendor(uuid,text,text,text,text,text,double precision,double precision,numeric,text,text,text,boolean,text,jsonb);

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
  p_banner_url text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  created_vendor uuid;
  duration_hours numeric;
BEGIN
  IF NOT public.p0_actor_can(p_actor,'create') THEN
    RAISE EXCEPTION 'Not authorized to create P0 vendors';
  END IF;
  IF coalesce(trim(p_name),'')='' OR coalesce(trim(p_category),'')='' OR coalesce(trim(p_locality),'')='' THEN
    RAISE EXCEPTION 'Business name, category and locality are required';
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
    owner_id,plan_id,vendor_kind,p0_created_by,p0_contact_name,p0_contact_phone,p0_fssai_required,
    name,category,description,locality,address,latitude,longitude,service_radius_km,
    verification_status,operational_status,marketplace_visible,connect_enabled,whatsapp_number,logo_url,banner_url,
    operating_hours,delivery_enabled,pickup_enabled,store_open_today
  )
  VALUES (
    NULL,NULL,'p0_connect',p_actor,trim(p_contact_name),trim(p_contact_phone),coalesce(p_fssai_required,false),
    trim(p_name),trim(p_category),nullif(trim(p_description),''),trim(p_locality),nullif(trim(p_address),''),
    p_latitude,p_longitude,p_service_radius_km,'submitted','inactive',false,false,p_whatsapp_number,
    nullif(trim(p_logo_url),''),nullif(trim(p_banner_url),''),jsonb_build_object('duration_hours',duration_hours),false,true,false
  )
  RETURNING id INTO created_vendor;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  SELECT p_actor,profile.role,'p0_vendor_created','vendor',created_vendor::text,
    jsonb_build_object(
      'vendor_kind','p0_connect',
      'verification_status','submitted',
      'operational_status','inactive',
      'marketplace_visible',false,
      'has_logo',nullif(trim(p_logo_url),'') IS NOT NULL,
      'has_cover',nullif(trim(p_banner_url),'') IS NOT NULL
    )
  FROM public.profiles AS profile WHERE profile.id=p_actor;
  RETURN created_vendor;
END
$function$;

CREATE OR REPLACE FUNCTION public.p0_update_vendor_images(
  p_actor uuid,
  p_vendor uuid,
  p_logo_url text DEFAULT NULL,
  p_banner_url text DEFAULT NULL,
  p_clear_logo boolean DEFAULT false,
  p_clear_banner boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  vendor_row public.vendors;
  next_logo text;
  next_banner text;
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

  UPDATE public.vendors
  SET logo_url=next_logo,
      banner_url=next_banner,
      updated_at=now()
  WHERE id=p_vendor;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,before_data,after_data)
  SELECT p_actor,profile.role,'p0_vendor_images_updated','vendor',p_vendor::text,
    jsonb_build_object('logo_url',vendor_row.logo_url,'banner_url',vendor_row.banner_url),
    jsonb_build_object('logo_url',next_logo,'banner_url',next_banner)
  FROM public.profiles AS profile WHERE profile.id=p_actor;

  RETURN jsonb_build_object('id', p_vendor, 'logo_url', next_logo, 'banner_url', next_banner);
END
$function$;

REVOKE ALL ON FUNCTION public.p0_create_vendor(uuid,text,text,text,text,text,double precision,double precision,numeric,text,text,text,boolean,text,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p0_create_vendor(uuid,text,text,text,text,text,double precision,double precision,numeric,text,text,text,boolean,text,jsonb,text) TO service_role;

REVOKE ALL ON FUNCTION public.p0_update_vendor_images(uuid,uuid,text,text,boolean,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p0_update_vendor_images(uuid,uuid,text,text,boolean,boolean) TO service_role;

NOTIFY pgrst,'reload schema';

COMMIT;
