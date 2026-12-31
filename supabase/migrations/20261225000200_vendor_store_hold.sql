-- Vendor Store Hold / Release Control
-- Non-destructive, idempotent migration.
-- Keeps Store Hold status completely independent of Vendor verification,
-- subscription payment, activation, and regular store_open_today controls.

BEGIN;

-- 1. Store Hold columns on public.vendors
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS store_on_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS store_hold_reason text,
  ADD COLUMN IF NOT EXISTS store_hold_remarks text,
  ADD COLUMN IF NOT EXISTS store_hold_at timestamptz,
  ADD COLUMN IF NOT EXISTS store_hold_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS store_hold_by_name text,
  ADD COLUMN IF NOT EXISTS store_hold_checklist jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS store_hold_released_at timestamptz,
  ADD COLUMN IF NOT EXISTS store_hold_released_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS store_hold_released_by_name text,
  ADD COLUMN IF NOT EXISTS store_hold_release_remarks text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'vendors_store_hold_reason_check'
      AND conrelid = 'public.vendors'::regclass
  ) THEN
    ALTER TABLE public.vendors
      ADD CONSTRAINT vendors_store_hold_reason_check
      CHECK (
        store_hold_reason IS NULL
        OR store_hold_reason IN ('emergency', 'onboarding_sop', 'catalogue_review', 'first_order_readiness')
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_vendors_store_on_hold
  ON public.vendors (store_on_hold)
  WHERE store_on_hold = true;

-- 2. Dedicated Store Hold / Release Audit History table
CREATE TABLE IF NOT EXISTS public.vendor_store_hold_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES public.vendors(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('hold', 'release', 'checklist_updated')),
  reason text,
  remarks text NOT NULL,
  checklist jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name text NOT NULL,
  actor_role text NOT NULL,
  previous_open_today boolean,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vendor_store_hold_logs_vendor
  ON public.vendor_store_hold_logs (vendor_id, created_at DESC);

ALTER TABLE public.vendor_store_hold_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vendor_store_hold_logs_select ON public.vendor_store_hold_logs;
CREATE POLICY vendor_store_hold_logs_select ON public.vendor_store_hold_logs
  FOR SELECT USING (
    public.owns_vendor(vendor_id) OR public.current_app_role() IN ('operations', 'admin')
  );

REVOKE INSERT, UPDATE, DELETE ON TABLE public.vendor_store_hold_logs FROM anon, authenticated;
GRANT SELECT ON TABLE public.vendor_store_hold_logs TO authenticated;
GRANT ALL ON TABLE public.vendor_store_hold_logs TO service_role;

-- 3. Trigger guard: prevent Vendors from reopening or bypassing Store Hold directly
CREATE OR REPLACE FUNCTION public.enforce_vendor_store_hold_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  caller_role public.app_role;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    caller_role := public.current_app_role();
    IF caller_role = 'vendor' THEN
      IF NEW.store_on_hold IS DISTINCT FROM OLD.store_on_hold
         OR NEW.store_hold_reason IS DISTINCT FROM OLD.store_hold_reason
         OR NEW.store_hold_remarks IS DISTINCT FROM OLD.store_hold_remarks
         OR NEW.store_hold_at IS DISTINCT FROM OLD.store_hold_at
         OR NEW.store_hold_by IS DISTINCT FROM OLD.store_hold_by
         OR NEW.store_hold_by_name IS DISTINCT FROM OLD.store_hold_by_name
         OR NEW.store_hold_checklist IS DISTINCT FROM OLD.store_hold_checklist
         OR NEW.store_hold_released_at IS DISTINCT FROM OLD.store_hold_released_at
         OR NEW.store_hold_released_by IS DISTINCT FROM OLD.store_hold_released_by
         OR NEW.store_hold_released_by_name IS DISTINCT FROM OLD.store_hold_released_by_name
         OR NEW.store_hold_release_remarks IS DISTINCT FROM OLD.store_hold_release_remarks THEN
        RAISE EXCEPTION 'Store Hold controls can only be changed by authorized Admin or Operations staff.';
      END IF;
      IF coalesce(NEW.store_on_hold, false) IS TRUE AND NEW.store_open_today IS TRUE THEN
        RAISE EXCEPTION 'Your store is On Hold by Sheplates and cannot be reopened until Operations or Admin releases it.';
      END IF;
    END IF;
  END IF;

  IF coalesce(NEW.store_on_hold, false) IS TRUE AND NEW.store_open_today IS TRUE THEN
    NEW.store_open_today := false;
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_enforce_vendor_store_hold_gate ON public.vendors;
CREATE TRIGGER trg_enforce_vendor_store_hold_gate
  BEFORE UPDATE ON public.vendors
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_vendor_store_hold_gate();

-- 4. SECURITY DEFINER RPC: Place Store on Hold
CREATE OR REPLACE FUNCTION public.set_vendor_store_hold(
  p_vendor uuid,
  p_reason text,
  p_remarks text,
  p_actor uuid,
  p_actor_name text,
  p_actor_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_row public.vendors;
  v_remarks text := trim(coalesce(p_remarks, ''));
  v_reason text := trim(coalesce(p_reason, ''));
  v_actor_name text := coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Sheplates Staff');
  v_actor_role_text text := coalesce(nullif(lower(trim(coalesce(p_actor_role, ''))), ''), 'operations');
  v_actor_role public.app_role := CASE v_actor_role_text
    WHEN 'admin' THEN 'admin'::public.app_role
    WHEN 'vendor' THEN 'vendor'::public.app_role
    WHEN 'customer' THEN 'customer'::public.app_role
    ELSE 'operations'::public.app_role
  END;
  v_now timestamptz := now();
  v_reason_label text;
BEGIN
  IF v_reason NOT IN ('emergency', 'onboarding_sop', 'catalogue_review', 'first_order_readiness') THEN
    RAISE EXCEPTION 'Select a valid store hold reason.';
  END IF;
  IF length(v_remarks) < 3 THEN
    RAISE EXCEPTION 'Mandatory remarks (at least 3 characters) are required when placing a store on hold.';
  END IF;

  SELECT * INTO v_row FROM public.vendors WHERE id = p_vendor FOR UPDATE;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'Vendor not found.';
  END IF;

  v_reason_label := CASE v_reason
    WHEN 'emergency' THEN 'Emergency situation'
    WHEN 'onboarding_sop' THEN 'Onboarding and SOP verification'
    WHEN 'catalogue_review' THEN 'Catalogue and content review'
    ELSE 'First-order readiness checks'
  END;

  UPDATE public.vendors
  SET store_on_hold = true,
      store_hold_reason = v_reason,
      store_hold_remarks = v_remarks,
      store_hold_at = v_now,
      store_hold_by = p_actor,
      store_hold_by_name = v_actor_name,
      store_open_today = false,
      updated_at = v_now
  WHERE id = p_vendor;

  INSERT INTO public.vendor_store_hold_logs(
    vendor_id, action, reason, remarks, checklist, actor_id, actor_name, actor_role, previous_open_today, created_at
  ) VALUES (
    p_vendor, 'hold', v_reason, v_remarks, coalesce(v_row.store_hold_checklist, '{}'::jsonb),
    p_actor, v_actor_name, v_actor_role_text,
    v_row.store_open_today, v_now
  );

  INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, before_data, after_data)
  VALUES (
    p_actor,
    v_actor_role,
    'vendor_store_hold',
    'vendor',
    p_vendor::text,
    jsonb_build_object('store_on_hold', v_row.store_on_hold, 'store_open_today', v_row.store_open_today),
    jsonb_build_object(
      'store_on_hold', true,
      'reason', v_reason,
      'remarks', v_remarks,
      'actor_name', v_actor_name,
      'at', v_now
    )
  );

  IF v_row.owner_id IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id, kind, title, body, entity_type, entity_id)
    VALUES (
      v_row.owner_id,
      'vendor_store_hold',
      'Store placed On Hold by Sheplates',
      format('Your store (%s) has been temporarily placed on hold for %s. Remarks: %s. Existing orders and subscriptions are preserved.', v_row.name, v_reason_label, v_remarks),
      'vendor',
      p_vendor::text
    );
  END IF;

  RETURN jsonb_build_object(
    'store_on_hold', true,
    'store_hold_reason', v_reason,
    'store_hold_remarks', v_remarks,
    'store_hold_at', v_now,
    'store_hold_by_name', v_actor_name,
    'store_open_today', false
  );
END
$function$;

-- 5. SECURITY DEFINER RPC: Release Store Hold (requires all 6 readiness checks + mandatory remarks)
CREATE OR REPLACE FUNCTION public.release_vendor_store_hold(
  p_vendor uuid,
  p_remarks text,
  p_checklist jsonb,
  p_actor uuid,
  p_actor_name text,
  p_actor_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_row public.vendors;
  v_remarks text := trim(coalesce(p_remarks, ''));
  v_actor_name text := coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Sheplates Staff');
  v_actor_role_text text := coalesce(nullif(lower(trim(coalesce(p_actor_role, ''))), ''), 'operations');
  v_actor_role public.app_role := CASE v_actor_role_text
    WHEN 'admin' THEN 'admin'::public.app_role
    WHEN 'vendor' THEN 'vendor'::public.app_role
    WHEN 'customer' THEN 'customer'::public.app_role
    ELSE 'operations'::public.app_role
  END;
  v_now timestamptz := now();
  v_checklist jsonb := coalesce(p_checklist, '{}'::jsonb);
BEGIN
  IF length(v_remarks) < 3 THEN
    RAISE EXCEPTION 'Mandatory remarks (at least 3 characters) are required when releasing a store from hold.';
  END IF;

  IF NOT (
    coalesce((v_checklist->>'catalogue_pricing')::boolean, false)
    AND coalesce((v_checklist->>'images_descriptions')::boolean, false)
    AND coalesce((v_checklist->>'delivery_coverage')::boolean, false)
    AND coalesce((v_checklist->>'food_shorts')::boolean, false)
    AND coalesce((v_checklist->>'food_drops')::boolean, false)
    AND coalesce((v_checklist->>'store_info')::boolean, false)
  ) THEN
    RAISE EXCEPTION 'Complete all 6 Vendor Readiness Checklist items before releasing the store.';
  END IF;

  SELECT * INTO v_row FROM public.vendors WHERE id = p_vendor FOR UPDATE;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'Vendor not found.';
  END IF;

  UPDATE public.vendors
  SET store_on_hold = false,
      store_hold_checklist = v_checklist,
      store_hold_released_at = v_now,
      store_hold_released_by = p_actor,
      store_hold_released_by_name = v_actor_name,
      store_hold_release_remarks = v_remarks,
      updated_at = v_now
  WHERE id = p_vendor;

  INSERT INTO public.vendor_store_hold_logs(
    vendor_id, action, reason, remarks, checklist, actor_id, actor_name, actor_role, previous_open_today, created_at
  ) VALUES (
    p_vendor, 'release', v_row.store_hold_reason, v_remarks, v_checklist,
    p_actor, v_actor_name, v_actor_role_text,
    v_row.store_open_today, v_now
  );

  INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, before_data, after_data)
  VALUES (
    p_actor,
    v_actor_role,
    'vendor_store_released',
    'vendor',
    p_vendor::text,
    jsonb_build_object('store_on_hold', v_row.store_on_hold, 'store_hold_reason', v_row.store_hold_reason),
    jsonb_build_object(
      'store_on_hold', false,
      'remarks', v_remarks,
      'checklist', v_checklist,
      'actor_name', v_actor_name,
      'at', v_now
    )
  );

  IF v_row.owner_id IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id, kind, title, body, entity_type, entity_id)
    VALUES (
      v_row.owner_id,
      'vendor_store_hold',
      'Store Hold released by Sheplates',
      format('The hold on %s has been released. Remarks: %s. You can now reopen your store when ready from Store & radius.', v_row.name, v_remarks),
      'vendor',
      p_vendor::text
    );
  END IF;

  RETURN jsonb_build_object(
    'store_on_hold', false,
    'store_hold_checklist', v_checklist,
    'store_hold_released_at', v_now,
    'store_hold_released_by_name', v_actor_name,
    'store_hold_release_remarks', v_remarks
  );
END
$function$;

REVOKE ALL ON FUNCTION public.set_vendor_store_hold(uuid, text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_vendor_store_hold(uuid, text, jsonb, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_vendor_store_hold(uuid, text, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_vendor_store_hold(uuid, text, jsonb, uuid, text, text) TO service_role;

-- 6. Keep customer discovery RPCs aligned with Store Hold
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
      and coalesce(vendor.store_on_hold, false) = false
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
    and coalesce(store_on_hold, false) = false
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

NOTIFY pgrst, 'reload schema';

COMMIT;
