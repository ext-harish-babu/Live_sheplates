-- Rename City-wide Brands -> Food Brands, disable self pickup for Food Brands vendors,
-- assign Crown as the default plan for Food Brands vendors, and update marketplace_menu_nearby.

update public.vendors
set
  category = 'Food Brands',
  vendor_type = case
    when lower(coalesce(vendor_type, '')) in ('city-wide brands', 'city-wide brand', 'food brand', 'food brands') then 'Food Brands'
    else vendor_type
  end,
  pickup_enabled = false,
  delivery_enabled = true,
  service_area = coalesce(service_area, 'chennai'),
  updated_at = now()
where lower(coalesce(category, '')) in ('city-wide brands', 'city-wide brand', 'food brand', 'food brands')
   or lower(coalesce(vendor_type, '')) in ('city-wide brands', 'city-wide brand', 'food brand', 'food brands');

update public.vendors v
set
  plan_id = p.id,
  updated_at = now()
from public.vendor_plans p
where p.code = 'crown'
  and (
    lower(coalesce(v.category, '')) in ('city-wide brands', 'city-wide brand', 'food brand', 'food brands')
    or lower(coalesce(v.vendor_type, '')) in ('city-wide brands', 'city-wide brand', 'food brand', 'food brands')
  )
  and v.plan_id is distinct from p.id;

update public.vendor_compliance_profiles
set
  vendor_type = 'Food Brands',
  service_area = coalesce(service_area, 'chennai'),
  updated_at = now()
where lower(coalesce(vendor_type, '')) in ('city-wide brands', 'city-wide brand', 'food brand', 'food brands');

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
