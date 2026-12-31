-- Optional Multi-Angle Gallery & 360° Spin Video support for products
-- Backward-compatible & idempotent: existing single-image products continue working untouched.

BEGIN;

-- 1. Add optional media columns to public.vendor_menu_items
ALTER TABLE public.vendor_menu_items
  ADD COLUMN IF NOT EXISTS gallery_images jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS spin_video_url text;

-- 2. Security-definer reader RPC so Customers can read public product gallery & 360° spin video
--    (mirrors product_today_availability because customers cannot SELECT vendor_menu_items directly under RLS).
CREATE OR REPLACE FUNCTION public.product_media_details(p_ids uuid[])
RETURNS TABLE (id uuid, gallery_images jsonb, spin_video_url text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT
    m.id,
    coalesce(m.gallery_images, '[]'::jsonb) AS gallery_images,
    m.spin_video_url
  FROM public.vendor_menu_items m
  JOIN public.vendors v ON v.id = m.vendor_id
  WHERE m.id = ANY(p_ids)
    AND (
      public.owns_vendor(m.vendor_id)
      OR public.current_app_role() IN ('operations', 'admin')
      OR (m.active AND v.verification_status = 'verified' AND v.marketplace_visible)
    );
$function$;

REVOKE ALL ON FUNCTION public.product_media_details(uuid[]) FROM public;
GRANT EXECUTE ON FUNCTION public.product_media_details(uuid[]) TO anon, authenticated;

-- 3. Include gallery_images & spin_video_url in get_guest_vendor_store(uuid)
CREATE OR REPLACE FUNCTION public.get_guest_vendor_store(p_vendor_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_vendor record;
  v_items jsonb;
  v_drops jsonb;
  today_ist date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  SELECT id, name, category, description, logo_url, banner_url, locality, address,
         latitude, longitude, service_radius_km, delivery_enabled, pickup_enabled,
         store_open_today, verification_status, operational_status
  INTO v_vendor
  FROM public.vendors
  WHERE id = p_vendor_id
    AND vendor_kind = 'subscription'
    AND verification_status = 'verified'
    AND operational_status = 'active'
    AND marketplace_visible = true
    AND coalesce(store_on_hold, false) = false
    AND coalesce(admin_suspended, false) = false
    AND coalesce(subscription_status, 'active') NOT IN ('grace_period', 'expired')
    AND (
      coalesce(subscription_date_verification_status, '') IN ('pending_review', 'incomplete_payment_record')
      OR coalesce(period_end, subscription_expires_at) IS NULL
      OR (coalesce(period_end, subscription_expires_at) AT TIME ZONE 'Asia/Kolkata')::date >= today_ist
    );

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'vendor_id', i.vendor_id,
    'name', i.name,
    'category', i.category,
    'description', i.description,
    'unit', i.unit,
    'customer_price', round(i.vendor_base_price * (1 + coalesce(m.markup_percent, 0) / 100), 2),
    'stock_quantity', i.stock_quantity,
    'quantity_step', i.quantity_step,
    'image_url', i.image_url,
    'gallery_images', coalesce(i.gallery_images, '[]'::jsonb),
    'spin_video_url', i.spin_video_url,
    'calories_per_unit', i.calories_per_unit,
    'protein_g', i.protein_g,
    'carbs_g', i.carbs_g,
    'fat_g', i.fat_g,
    'fibre_g', i.fibre_g,
    'dietary_tags', i.dietary_tags,
    'pack_amount', i.pack_amount,
    'pack_measure', i.pack_measure,
    'active', i.active,
    'available_today', (i.available_today = true AND i.available_today_date = today_ist),
    'available_today_date', i.available_today_date
  )), '[]'::jsonb)
  INTO v_items
  FROM public.vendor_menu_items i
  LEFT JOIN public.vendor_item_markups m ON m.menu_item_id = i.id
  WHERE i.vendor_id = p_vendor_id AND i.active = true;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id,
    'vendor_id', d.vendor_id,
    'product_id', d.product_id,
    'title', d.title,
    'original_price', d.original_price,
    'drop_price', d.drop_price,
    'remaining_quantity', d.remaining_quantity,
    'starts_at', d.starts_at,
    'ends_at', d.ends_at,
    'status', d.status
  )), '[]'::jsonb)
  INTO v_drops
  FROM public.food_drops d
  WHERE d.vendor_id = p_vendor_id AND d.status IN ('active', 'live', 'scheduled');

  RETURN jsonb_build_object('vendor', to_jsonb(v_vendor), 'items', v_items, 'food_drops', v_drops);
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
