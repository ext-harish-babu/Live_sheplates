-- City-wide Brands category: fixed Chennai-wide delivery charge and office hub support.

alter table public.vendors
  add column if not exists fixed_delivery_charge numeric(10,2),
  add column if not exists service_area text;

alter table public.vendor_compliance_profiles
  add column if not exists fixed_delivery_charge numeric(10,2),
  add column if not exists service_area text;

create or replace function public.is_within_chennai_service_area(lat double precision, lng double precision)
returns boolean
language sql
immutable
as $$
  select lat is not null
    and lng is not null
    and lat between 12.75 and 13.35
    and lng between 79.90 and 80.36;
$$;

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
      item.pack_amount,item.pack_measure,vendor.delivery_enabled,vendor.pickup_enabled,
      vendor.service_radius_km,vendor.category as vendor_category,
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
      and (vendor.delivery_enabled or vendor.pickup_enabled)
  )
  select item_id,vendor_id,vendor_name,item_name,category,unit,quantity_step,stock_quantity,image_url,
    customer_price,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,
    pack_measure,delivery_enabled,pickup_enabled,round(calculated_distance_km::numeric,2),
    vendor_lat,vendor_lng,vendor_plan_code
  from eligible
  where (
    vendor_category = 'City-wide Brands'
    and public.is_within_chennai_service_area(customer_lat, customer_lng)
  ) or (
    vendor_category <> 'City-wide Brands'
    and calculated_distance_km <= service_radius_km
  )
  order by calculated_distance_km,item_name
$function$;
