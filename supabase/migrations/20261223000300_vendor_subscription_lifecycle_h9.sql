-- Task H9: Automated Subscription Reminders (7/3/1 days), Grace Period (3 days), Expiry & Shop Restoration
-- Safe, idempotent, non-destructive migration. Uses Asia/Kolkata calendar dates and Founder-approved rules:
--   - Grace period duration: 3 calendar days after period_end (configurable via platform_settings 'subscription_lifecycle')
--   - Grace period shop rule: Shop is hidden from customers and new orders are blocked immediately during grace period

-- 1. Seed Founder-approved subscription lifecycle settings (editable cleanly without code changes)
INSERT INTO public.platform_settings (setting_key, config, updated_at)
VALUES (
  'subscription_lifecycle',
  jsonb_build_object(
    'grace_period_days', 3,
    'grace_period_shop_visible', false,
    'grace_period_ordering_enabled', false,
    'reminder_intervals_days', jsonb_build_array(7, 3, 1)
  ),
  now()
)
ON CONFLICT (setting_key) DO NOTHING;

-- 2. Extend public.vendors with H9 lifecycle tracking fields
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS subscription_status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS grace_period_end timestamptz,
  ADD COLUMN IF NOT EXISTS subscription_hidden_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_reminder_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_reminder_days integer,
  ADD COLUMN IF NOT EXISTS admin_suspended boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS base_amount_inr numeric(10, 2),
  ADD COLUMN IF NOT EXISTS gst_amount_inr numeric(10, 2);

DO $$
DECLARE
  c record;
BEGIN
  IF to_regclass('public.vendors') IS NOT NULL THEN
    FOR c IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.vendors'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%subscription_status%'
    LOOP
      EXECUTE format('ALTER TABLE public.vendors DROP CONSTRAINT %I', c.conname);
    END LOOP;

    ALTER TABLE public.vendors
      ADD CONSTRAINT vendors_subscription_status_check
      CHECK (subscription_status IN ('active', 'expiring_soon', 'grace_period', 'expired', 'pending_payment', 'awaiting_activation'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_vendors_subscription_lifecycle_h9
  ON public.vendors (vendor_kind, operational_status, subscription_status, grace_period_end)
  WHERE vendor_kind = 'subscription';

-- 3. Extend vendor_subscription_reminders to support 7/3/1 day intervals + delivery logs + retries
ALTER TABLE public.vendor_subscription_reminders
  ADD COLUMN IF NOT EXISTS reminder_interval_days integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'sent',
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

DO $$
BEGIN
  IF to_regclass('public.vendor_subscription_reminders') IS NOT NULL THEN
    ALTER TABLE public.vendor_subscription_reminders
      DROP CONSTRAINT IF EXISTS uq_vendor_subscription_reminder_cycle;
    DROP INDEX IF EXISTS uq_vendor_subscription_reminder_cycle;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_vendor_sub_reminder_cycle_interval
      ON public.vendor_subscription_reminders (vendor_id, expiry_date, reminder_interval_days);
  END IF;
END $$;

-- 4. Execution & transition audit log table for scheduled subscription lifecycle jobs
CREATE TABLE IF NOT EXISTS public.vendor_subscription_lifecycle_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid REFERENCES public.vendors(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  previous_status text,
  next_status text,
  period_end timestamptz,
  grace_period_end timestamptz,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vendor_sub_lifecycle_logs_vendor
  ON public.vendor_subscription_lifecycle_logs (vendor_id, created_at DESC);

ALTER TABLE public.vendor_subscription_lifecycle_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vendor_subscription_lifecycle_logs FROM anon, authenticated;

-- 5. Keep customer-facing marketplace & guest RPCs aligned with subscription expiry/grace rules in Asia/Kolkata
create or replace function public.marketplace_menu_nearby(customer_lat double precision, customer_lng double precision)
returns table(
  item_id uuid,vendor_id uuid,vendor_name text,item_name text,category text,unit text,
  quantity_step numeric,stock_quantity numeric,image_url text,customer_price numeric,
  calories_per_unit numeric,protein_g numeric,carbs_g numeric,fat_g numeric,fibre_g numeric,
  dietary_tags text[],pack_amount numeric,pack_measure text,delivery_enabled boolean,
  pickup_enabled boolean,distance_km numeric,vendor_lat double precision,vendor_lng double precision,
  vendor_plan_code text
)
language sql stable security definer
set search_path=pg_catalog, public
as $function$
  with eligible as (
    select item.id as item_id,vendor.id as vendor_id,vendor.name as vendor_name,
      item.name as item_name,item.category,item.unit,item.quantity_step,item.stock_quantity,item.image_url,
      round(item.vendor_base_price*(1+coalesce(markup.markup_percent,0)/100),2) as customer_price,
      item.calories_per_unit,item.protein_g,item.carbs_g,item.fat_g,item.fibre_g,item.dietary_tags,
      item.pack_amount,item.pack_measure,vendor.delivery_enabled,
      case
        when lower(coalesce(vendor.category, '')) in ('food brand', 'food brands', 'city-wide brands', 'city-wide brand')
          or lower(coalesce(vendor.vendor_type, '')) in ('food brand', 'food brands', 'city-wide brands', 'city-wide brand')
        then false
        else vendor.pickup_enabled
      end as pickup_enabled,
      vendor.service_radius_km,vendor.category as vendor_category,vendor.vendor_type as vendor_type,
      vendor.latitude::double precision as vendor_lat,
      vendor.longitude::double precision as vendor_lng,coalesce(plan.code,'crave') as vendor_plan_code,
      6371*2*asin(sqrt(
        power(sin(radians((vendor.latitude::double precision-customer_lat)/2)),2)
        +cos(radians(customer_lat))*cos(radians(vendor.latitude::double precision))
        *power(sin(radians((vendor.longitude::double precision-customer_lng)/2)),2)
      )) as calculated_distance_km
    from public.vendor_menu_items item
    join public.vendors vendor on vendor.id=item.vendor_id
    LEFT join public.vendor_item_markups markup on markup.menu_item_id=item.id
    LEFT join public.vendor_plans plan on plan.id=vendor.plan_id
    where customer_lat between -90 and 90 and customer_lng between -180 and 180
      and vendor.vendor_kind='subscription'
      and coalesce(plan.code,'crave')<>'taster'
      and vendor.latitude is not null and vendor.longitude is not null
      and vendor.latitude between -90 and 90 and vendor.longitude between -180 and 180
      and item.active and item.stock_quantity>0
      and vendor.verification_status='verified' and vendor.operational_status='active'
      and vendor.marketplace_visible and vendor.store_open_today
      and coalesce(vendor.admin_suspended, false) = false
      and coalesce(vendor.subscription_status, 'active') not in ('grace_period', 'expired')
      and (
        coalesce(vendor.subscription_date_verification_status, '') in ('pending_review', 'incomplete_payment_record')
        or coalesce(vendor.period_end, vendor.subscription_expires_at) is null
        or (coalesce(vendor.period_end, vendor.subscription_expires_at) at time zone 'Asia/Kolkata')::date >= (now() at time zone 'Asia/Kolkata')::date
      )
      and (
        vendor.delivery_enabled
        or (
          vendor.pickup_enabled
          and lower(coalesce(vendor.category, '')) not in ('food brand', 'food brands', 'city-wide brands', 'city-wide brand')
          and lower(coalesce(vendor.vendor_type, '')) not in ('food brand', 'food brands', 'city-wide brands', 'city-wide brand')
        )
      )
  )
  select item_id,vendor_id,vendor_name,item_name,category,unit,quantity_step,stock_quantity,image_url,
    customer_price,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,
    pack_measure,delivery_enabled,pickup_enabled,round(calculated_distance_km::numeric,2),
    vendor_lat,vendor_lng,vendor_plan_code
  from eligible
  where (
    (
      lower(coalesce(vendor_category, '')) in ('food brand', 'food brands', 'city-wide brands', 'city-wide brand')
      or lower(coalesce(vendor_type, '')) in ('food brand', 'food brands', 'city-wide brands', 'city-wide brand')
    )
    and public.is_within_chennai_service_area(customer_lat, customer_lng)
  ) or (
    lower(coalesce(vendor_category, '')) not in ('food brand', 'food brands', 'city-wide brands', 'city-wide brand')
    and lower(coalesce(vendor_type, '')) not in ('food brand', 'food brands', 'city-wide brands', 'city-wide brand')
    and calculated_distance_km <= service_radius_km
  )
  order by calculated_distance_km,item_name
$function$;

create or replace function public.get_guest_vendor_store(p_vendor_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_vendor record;
  v_items jsonb;
  v_drops jsonb;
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
      or (coalesce(period_end, subscription_expires_at) at time zone 'Asia/Kolkata')::date >= (now() at time zone 'Asia/Kolkata')::date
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
    'active', i.active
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
