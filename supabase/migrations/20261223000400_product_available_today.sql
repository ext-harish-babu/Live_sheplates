-- Product-Level Same-Day Availability ("Available Today") with Asia/Kolkata midnight daily reset
-- Backward-compatible & idempotent migration. Keeps existing products disabled (available_today = false) by default.

-- 1. Add date-specific same-day availability columns to public.vendor_menu_items
ALTER TABLE public.vendor_menu_items
  ADD COLUMN IF NOT EXISTS available_today boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS available_today_date date;

CREATE INDEX IF NOT EXISTS idx_vendor_menu_items_available_today
  ON public.vendor_menu_items (vendor_id, available_today, available_today_date)
  WHERE available_today = true;

-- 2. Scheduled/cron helper to reset stale available_today flags at/after midnight Asia/Kolkata
CREATE OR REPLACE FUNCTION public.reset_stale_available_today_flags()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  today_ist date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  affected integer := 0;
BEGIN
  UPDATE public.vendor_menu_items
  SET available_today = false,
      available_today_date = NULL,
      updated_at = now()
  WHERE available_today = true
    AND (available_today_date IS NULL OR available_today_date < today_ist);

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END
$function$;

REVOKE ALL ON FUNCTION public.reset_stale_available_today_flags() FROM public, anon, authenticated;

-- 2b. Security-definer reader RPC so Customer marketplace & Schedule views receive date-scoped available_today
-- (Customers cannot directly SELECT vendor_menu_items due to RLS; mirrors product_food_types).
CREATE OR REPLACE FUNCTION public.product_today_availability(p_ids uuid[])
RETURNS TABLE (id uuid, available_today boolean, available_today_date date)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  WITH ist_today AS (
    SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS d
  )
  SELECT
    m.id,
    (m.available_today = true AND m.available_today_date = ist_today.d) AS available_today,
    m.available_today_date
  FROM public.vendor_menu_items m
  JOIN public.vendors v ON v.id = m.vendor_id
  CROSS JOIN ist_today
  WHERE m.id = ANY(p_ids)
    AND (
      public.owns_vendor(m.vendor_id)
      OR public.current_app_role() IN ('operations', 'admin')
      OR (m.active AND v.verification_status = 'verified' AND v.marketplace_visible)
    );
$function$;

REVOKE ALL ON FUNCTION public.product_today_availability(uuid[]) FROM public;
GRANT EXECUTE ON FUNCTION public.product_today_availability(uuid[]) TO anon, authenticated;

-- 3. Include date-scoped available_today in get_guest_vendor_store(uuid)
create or replace function public.get_guest_vendor_store(p_vendor_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_vendor record;
  v_items jsonb;
  v_drops jsonb;
  today_ist date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
begin
  select id, name, category, description, logo_url, banner_url, locality, address,
         latitude, longitude, service_radius_km, delivery_enabled, pickup_enabled,
         store_open_today, verification_status, operational_status
  into v_vendor
  from public.vendors
  where id = p_vendor_id
    and vendor_kind = 'subscription'
    and verification_status = 'verified'
    and operational_status = 'active'
    and marketplace_visible = true
    and coalesce(admin_suspended, false) = false
    and coalesce(subscription_status, 'active') not in ('grace_period', 'expired')
    and (
      coalesce(subscription_date_verification_status, '') in ('pending_review', 'incomplete_payment_record')
      or coalesce(period_end, subscription_expires_at) is null
      or (coalesce(period_end, subscription_expires_at) at time zone 'Asia/Kolkata')::date >= today_ist
    );

  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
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
  into v_items
  from public.vendor_menu_items i
  left join public.vendor_item_markups m on m.menu_item_id = i.id
  where i.vendor_id = p_vendor_id and i.active = true;

  select coalesce(jsonb_agg(jsonb_build_object(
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
  into v_drops
  from public.food_drops d
  where d.vendor_id = p_vendor_id and d.status in ('active', 'live', 'scheduled');

  return jsonb_build_object('vendor', to_jsonb(v_vendor), 'items', v_items, 'food_drops', v_drops);
end;
$$;
