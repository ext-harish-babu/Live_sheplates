-- Preserve existing live stores. Enrol new and still-unactivated subscription vendors.
alter table public.vendor_subscription_payments add column if not exists first_month_bonus boolean not null default false;
create unique index if not exists vendor_first_month_once on public.vendor_subscription_payments(vendor_id)
  where first_month_bonus and status='paid';

create table if not exists public.vendor_go_live (
  vendor_id uuid primary key references public.vendors(id) on delete cascade,
  started_at timestamptz not null,
  documents_at timestamptz,
  training_at timestamptz,
  setup_at timestamptz,
  content_at timestamptz,
  approved_at timestamptz,
  approved_by uuid,
  held boolean not null default true,
  checks text[] not null default '{}',
  reviewed_version text,
  constraint release_after_approval check (held or (approved_at is not null and approved_by is not null))
);
alter table public.vendor_go_live enable row level security;
revoke all on public.vendor_go_live from anon,authenticated;
grant select on public.vendor_go_live to service_role;

insert into public.vendor_go_live(vendor_id,started_at,documents_at)
select id,created_at,case when verification_status='verified' then updated_at end
from public.vendors where vendor_kind='subscription' and activated_at is null
  and operational_status <> 'active' and not marketplace_visible and coalesce(onboarding_status,'') not in ('active','live')
on conflict do nothing;

create or replace function public.vendor_setup_guard() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if tg_op='INSERT' then
    if new.vendor_kind='subscription' then
      if tg_when='BEFORE' then
        new.marketplace_visible=false;
        new.store_open_today=false;
      else
        insert into vendor_go_live(vendor_id,started_at,documents_at)
          values(new.id,new.created_at,case when new.verification_status='verified' then now() end);
      end if;
    end if;
  else
    if new.verification_status is distinct from old.verification_status then
      update vendor_go_live set documents_at=case when new.verification_status='verified' then now() end
        where vendor_id=new.id and approved_at is null;
    end if;
    if exists(select from vendor_go_live where vendor_id=new.id and held) then
      if new.store_open_today then raise exception 'Store is on hold until Operations releases it'; end if;
      new.marketplace_visible=false;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists zz_setup_guard on public.vendors;
create trigger zz_setup_guard before insert or update on public.vendors for each row execute function public.vendor_setup_guard();
drop trigger if exists setup_enrol on public.vendors;
create trigger setup_enrol after insert on public.vendors for each row execute function public.vendor_setup_guard();

-- Restrictive policies also cover direct client reads during setup.
create or replace function public.can_view_vendor_setup(vid uuid) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select not exists(select from vendor_go_live where vendor_id=vid and held)
    or current_app_role() in ('admin','operations')
    or exists(select from vendors where id=vid and owner_id=auth.uid())
$$;
do $$
declare t text;
begin
  foreach t in array array['vendor_menu_items','food_shorts','food_drops','vendor_outlets','vendor_delivery_slots'] loop
    if to_regclass('public.'||t) is not null then
      execute format('drop policy if exists setup_visibility on public.%I',t);
      execute format('create policy setup_visibility on public.%I as restrictive for select using (public.can_view_vendor_setup(vendor_id))',t);
    end if;
  end loop;
end $$;

create or replace function public.block_held_store_orders() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare vid uuid;
begin
  if tg_table_name='food_drop_claims' then
    select vendor_id into vid from food_drops where id=new.drop_id;
  else
    vid=new.vendor_id;
  end if;
  if exists(select from vendor_go_live where vendor_id=vid and held) then
    raise exception 'Store on hold. Orders are unavailable.';
  end if;
  return new;
end $$;
drop trigger if exists setup_orders on public.orders;
create trigger setup_orders before insert or update of vendor_id on public.orders
  for each row execute function public.block_held_store_orders();
drop trigger if exists setup_claims on public.food_drop_claims;
create trigger setup_claims before insert on public.food_drop_claims for each row execute function public.block_held_store_orders();

create or replace function public.setup_content_guard() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v record;
begin
  select vendors.activated_at, vendors.operational_status, p.code into v
  from vendor_go_live g join vendors on vendors.id=g.vendor_id join vendor_plans p on p.id=vendors.plan_id
  where g.vendor_id=new.vendor_id and g.approved_at is null;
  if found then
    if v.activated_at is null or v.operational_status <> 'active' then raise exception 'Account activation required'; end if;
    if tg_table_name='food_drops' and v.code not in ('thrive','crown') then
      raise exception 'Food Drops setup requires Thrive or Crown';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists setup_drops on public.food_drops;
create trigger setup_drops before insert or update on public.food_drops for each row execute function public.setup_content_guard();
drop trigger if exists setup_shorts on public.food_shorts;
create trigger setup_shorts before insert or update on public.food_shorts for each row execute function public.setup_content_guard();


CREATE OR REPLACE FUNCTION public.activate_verified_paid_vendor(target_vendor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  v_rec record;
  has_paid boolean := false;
  has_rejected_doc boolean := false;
  is_taster boolean := false;
BEGIN
  IF actor IS NULL OR public.current_app_role() IS NULL OR public.current_app_role() NOT IN ('operations','admin') THEN
    RAISE EXCEPTION 'Only Operations or Admin can activate vendors';
  END IF;

  SELECT v.id, v.owner_id, v.name, v.verification_status, v.terms_accepted,
         v.admin_review_required, v.admin_review_status, vp.code AS plan_code
  INTO v_rec
  FROM public.vendors v
  LEFT JOIN public.vendor_plans vp ON vp.id = v.plan_id
  WHERE v.id = target_vendor
  FOR UPDATE OF v;

  IF v_rec.id IS NULL THEN RAISE EXCEPTION 'Vendor not found'; END IF;
  IF v_rec.verification_status <> 'verified' THEN
    RAISE EXCEPTION 'All mandatory documents and verification must be approved before activation';
  END IF;
  IF v_rec.terms_accepted IS NOT TRUE THEN
    RAISE EXCEPTION 'Required vendor agreement must be accepted and signed before activation';
  END IF;
  IF v_rec.admin_review_required IS TRUE AND v_rec.admin_review_status <> 'approved' THEN
    RAISE EXCEPTION 'Super Admin special-case review must be approved before activation';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.vendor_documents
    WHERE vendor_id = target_vendor AND document_status = 'rejected'
  ) INTO has_rejected_doc;
  IF has_rejected_doc THEN
    RAISE EXCEPTION 'Cannot activate vendor while rejected documents remain unresolved';
  END IF;

  is_taster := lower(coalesce(v_rec.plan_code, '')) = 'taster';
  SELECT EXISTS (
    SELECT 1 FROM public.vendor_subscription_payments
    WHERE vendor_id = target_vendor AND status = 'paid'
  ) INTO has_paid;

  IF NOT has_paid AND NOT is_taster THEN
    RAISE EXCEPTION 'Subscription payment must be confirmed before activating vendor';
  END IF;

  IF EXISTS (SELECT FROM vendor_go_live WHERE vendor_id=target_vendor AND approved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Already activated. Use the store hold and release controls.';
  END IF;
  UPDATE vendor_go_live SET training_at=coalesce(training_at,now()) WHERE vendor_id=target_vendor;
  UPDATE public.vendors
  SET operational_status = 'active'::public.operational_status,
      marketplace_visible = NOT EXISTS (SELECT FROM vendor_go_live WHERE vendor_id=target_vendor AND held),
      subscription_status = CASE WHEN subscription_status='awaiting_activation' THEN 'active' ELSE subscription_status END,
      onboarding_status = 'active',
      activated_at = coalesce(activated_at,now()),
      activated_by = actor,
      store_open_today = false, -- Never auto-open the store on activation
      updated_at = now()
  WHERE id = target_vendor;

  IF v_rec.owner_id IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id,kind,title,body,entity_type,entity_id)
    VALUES(v_rec.owner_id,'vendor_activation','Account activated for setup',
      format('%s is ready for setup. Complete your catalogue and delivery settings. Operations will review your store before it goes live.', v_rec.name),
      'vendor',target_vendor::text);
  END IF;

  INSERT INTO public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
  VALUES(actor,public.current_app_role(),'vendor_activated','vendor',target_vendor::text,
    jsonb_build_object('vendor_name',v_rec.name,'activated_at',now()));
END
$function$;

-- Only the authenticated server endpoint may supply an actor. Derive applicability
-- and the review snapshot from persisted data while holding the vendor row lock.
create or replace function public.vendor_readiness(vid uuid, actor uuid, operation text,
    selected text[] default '{}', expected text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v vendors%rowtype;
  g vendor_go_live%rowtype;
  role_name text;
  plan text;
  required text[] := array['profile','catalogue','shorts'];
  missing text[] := '{}';
  content jsonb;
  revision text;
  link_at timestamptz;
  paid timestamptz;
  delivery boolean;
  drops boolean;
begin
  select role::text into role_name from profiles where id=actor;
  select * into strict v from vendors where id=vid for update;
  if not coalesce(role_name in ('admin','operations') or
      (role_name='vendor' and actor=v.owner_id and operation='read'),false) then
    raise exception 'Not authorized';
  end if;
  select * into g from vendor_go_live where vendor_id=vid for update;
  if not found then return null; end if;
  select code into plan from vendor_plans where id=v.plan_id;
  if plan is null then raise exception 'Vendor plan missing'; end if;
  delivery := v.delivery_enabled and plan <> 'taster';
  drops := plan in ('thrive','crown');
  if delivery then required=array_append(required,'delivery'); end if;
  if drops then required=array_append(required,'drops'); end if;
  select min(created_at),min(paid_at) filter (where status='paid') into link_at,paid
    from vendor_subscription_payments where vendor_id=vid and change_type='onboarding';

  select jsonb_build_object(
    'profile',jsonb_build_object('name',v.name,'description',v.description,'address',v.address,
        'category',v.category,'logo',v.logo_url,'banner',v.banner_url,'plan',plan,
        'hours',to_jsonb(v)->>'operating_hours','delivery charge',to_jsonb(v)->>'fixed_delivery_charge',
        'service area',to_jsonb(v)->>'service_area',
        'delivery',v.delivery_enabled,'pickup',v.pickup_enabled,'radius',v.service_radius_km,
        'slots',(select string_agg(slot_name||' '||start_time::text||' to '||end_time::text, ', ' order by id)
                 from vendor_delivery_slots where vendor_id=vid and is_active),
        'outlets',(select string_agg(name||' - '||address, '; ' order by id)
                   from vendor_outlets where vendor_id=vid and active)),
    'catalogue',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'description',i.description,
       'price',i.vendor_base_price,'unit',i.unit,'image',i.image_url,'active',i.active,'stock',i.stock_quantity,
       'category',i.category,'gst',i.gst_rate) order by i.id) from vendor_menu_items i where vendor_id=vid),'[]'),
    'delivery',coalesce((select jsonb_agg(full_name order by id) from vendor_delivery_staff where vendor_id=vid and active),'[]'),
    'shorts',coalesce((select jsonb_agg(jsonb_build_object('title',title,'caption',caption,'video',video_url,
       'product',product_id,'reach',reach_km) order by id) from food_shorts where vendor_id=vid and status='active'),'[]'),
    'drops',coalesce((select jsonb_agg(jsonb_build_object('title',title,'description',description,
       'price',drop_price,'start',starts_at,'end',ends_at,'product',product_id,'image',to_jsonb(d)->>'image_url',
       'remaining',remaining_quantity) order by id) from food_drops d where vendor_id=vid and status='active' and ends_at>now()),'[]')
  ) into content;
  revision=md5(content::text);
  if g.held and g.reviewed_version is distinct from revision then g.checks='{}'; g.setup_at=null; g.content_at=null; end if;
  if not exists(select from vendor_menu_items where vendor_id=vid and active) or
    exists(select from vendor_menu_items where vendor_id=vid and active and
      (vendor_base_price<=0 or nullif(trim(description),'') is null or nullif(trim(image_url),'') is null))
    then missing=array_append(missing,'catalogue'); end if;
  if delivery and jsonb_array_length(content->'delivery')=0 then missing=array_append(missing,'delivery'); end if;
  if jsonb_array_length(content->'shorts')=0 then missing=array_append(missing,'shorts'); end if;
  if drops and jsonb_array_length(content->'drops')=0 then missing=array_append(missing,'drops'); end if;
  if operation in ('save','approve') then
    if v.activated_at is null or g.training_at is null or v.operational_status not in ('active','paused') or not g.held then
      raise exception 'Activate the account after training before review';
    end if;
    if expected is distinct from revision then raise exception 'Content changed. Refresh and review again.'; end if;
    if selected is null or not selected <@ required or selected && missing then raise exception 'Review incomplete items'; end if;
    g.checks=selected;
    g.reviewed_version=revision;
    g.setup_at=case when 'catalogue'=any(selected) and (not delivery or 'delivery'=any(selected)) then coalesce(g.setup_at,now()) end;
    g.content_at=case when 'shorts'=any(selected) and (not drops or 'drops'=any(selected)) then coalesce(g.content_at,now()) end;
    if operation='approve' then
      if not required <@ selected or cardinality(missing)>0 or v.verification_status is distinct from 'verified'
        or not coalesce(v.terms_accepted,false) or (v.admin_review_required and v.admin_review_status is distinct from 'approved')
        or v.admin_suspended or (plan <> 'taster' and (paid is null or v.billing_status is distinct from 'paid'
        or coalesce(v.period_end,v.subscription_expires_at,'-infinity'::timestamptz)<=now()
        or v.subscription_status in ('expired','grace_period')))
        or exists(select from vendor_documents where vendor_id=vid and document_status='rejected') then
          raise exception 'Complete all checks and confirm verification and active subscription first';
      end if;
      g.approved_at=now(); g.approved_by=actor; g.held=false;
    end if;
  elsif operation='hold' then
    if g.held then raise exception 'Already held'; end if;
    g.held=true; g.checks='{}'; g.setup_at=null; g.content_at=null;
  elsif operation<>'read' then raise exception 'Unknown operation';
  end if;
  if operation<>'read' then
    update vendor_go_live set checks=g.checks,reviewed_version=g.reviewed_version,setup_at=g.setup_at,
      content_at=g.content_at,approved_at=g.approved_at,approved_by=g.approved_by,held=g.held where vendor_id=vid;
    if operation in ('approve','hold') then
      update vendors set marketplace_visible=not g.held,store_open_today=false,
        operational_status=case when not g.held then 'active'::public.operational_status else operational_status end,updated_at=now() where id=vid;
      insert into notifications(recipient_id,kind,title,body,entity_type,entity_id)
      values(v.owner_id,'vendor_activation',case when g.held then 'Store on hold' else 'Store approved to go live' end,
        case when g.held then 'Your store is hidden pending Operations review.' else 'Operations approved your store. Open your shop when ready to accept same-day orders.' end,'vendor',vid::text);
    end if;
    insert into audit_logs(actor_id,actor_role,action,entity_type,entity_id,after_data)
      values(actor,(select role from profiles where id=actor),'vendor_readiness_'||operation,'vendor',vid::text,to_jsonb(g));
  end if;
  return jsonb_build_object('journey',to_jsonb(g),'activated',v.activated_at,'linked',link_at,'paid',paid,
    'required',required,'missing',missing,'version',revision,'paymentRequired',plan <> 'taster',
    'content',case when role_name in ('admin','operations') then content end);
end $$;
revoke all on function public.vendor_readiness(uuid,uuid,text,text[],text) from public, anon, authenticated;
grant execute on function public.vendor_readiness(uuid,uuid,text,text[],text) to service_role;
notify pgrst,'reload schema';

