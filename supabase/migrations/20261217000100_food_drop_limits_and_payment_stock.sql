-- Food Drop Enhancements:
-- 1. Adds mandatory max_quantity_per_customer limit per Food Drop.
-- 2. Links product_schedules, orders, order_items, and food_drop_claims to food_drops.
-- 3. Defers Food Drop stock deduction strictly until backend payment confirmation,
--    with row-level locking (FOR UPDATE) and idempotency to prevent overselling
--    and duplicate deductions on repeated payment callbacks.

begin;

-- 1. Add max_quantity_per_customer to public.food_drops
alter table public.food_drops
  add column if not exists max_quantity_per_customer integer;

update public.food_drops
  set max_quantity_per_customer = greatest(1, coalesce(total_quantity, 1))
  where max_quantity_per_customer is null;

alter table public.food_drops
  alter column max_quantity_per_customer set default 1;

alter table public.food_drops
  alter column max_quantity_per_customer set not null;

alter table public.food_drops
  drop constraint if exists chk_food_drops_max_quantity_positive;

alter table public.food_drops
  add constraint chk_food_drops_max_quantity_positive
  check (max_quantity_per_customer >= 1);

-- 2. Track food_drop_id on schedules, orders, and order_items, plus order_id on claims
alter table public.product_schedules
  add column if not exists food_drop_id uuid references public.food_drops(id) on delete set null;

alter table public.orders
  add column if not exists food_drop_id uuid references public.food_drops(id) on delete set null;

alter table public.order_items
  add column if not exists food_drop_id uuid references public.food_drops(id) on delete set null;

alter table public.food_drop_claims
  add column if not exists order_id uuid references public.orders(id) on delete set null;

create unique index if not exists idx_food_drop_claims_order_drop_unique
  on public.food_drop_claims(order_id, drop_id)
  where order_id is not null;

create index if not exists idx_food_drop_claims_drop_customer
  on public.food_drop_claims(drop_id, customer_id);

-- 3. Update create_food_drop_with_stock to accept and validate max_quantity_per_customer
drop function if exists public.create_food_drop_with_stock(uuid, uuid, text, numeric, numeric, int, timestamptz, timestamptz, text);

create or replace function public.create_food_drop_with_stock(
  p_vendor_id uuid,
  p_product_id uuid,
  p_title text,
  p_drop_price numeric,
  p_original_price numeric,
  p_total_quantity int,
  p_starts_at timestamptz default null,
  p_ends_at timestamptz default null,
  p_description text default null,
  p_max_quantity_per_customer int default 1
)
returns public.food_drops
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prod record;
  v_starts_at timestamptz;
  v_ends_at timestamptz;
  v_drop public.food_drops;
begin
  if not public.food_drop_caller_may_manage(p_vendor_id) then
    raise exception 'You can only manage Food Drops for your own store.' using errcode = '42501';
  end if;
  if p_total_quantity is null then
    raise exception 'Please enter the number of units available.' using errcode = '22023';
  end if;
  if p_total_quantity <= 0 then
    raise exception 'Units available must be at least 1.' using errcode = '22023';
  end if;
  if p_max_quantity_per_customer is null or p_max_quantity_per_customer <= 0 then
    raise exception 'Maximum quantity per customer must be at least 1.' using errcode = '22023';
  end if;
  if p_max_quantity_per_customer > p_total_quantity then
    raise exception 'Maximum quantity per customer (%) cannot exceed total Food Drop stock (%).',
      p_max_quantity_per_customer, p_total_quantity
      using errcode = '22023';
  end if;

  select id, name, stock_quantity, active into v_prod
  from public.vendor_menu_items
  where id = p_product_id and vendor_id = p_vendor_id
  for update;

  if v_prod.id is null then
    raise exception 'Product not found.' using errcode = 'P0002';
  end if;
  if coalesce(v_prod.stock_quantity, 0) <= 0 then
    raise exception 'This product is out of stock. Add stock first.' using errcode = 'P0001';
  end if;
  if p_total_quantity > v_prod.stock_quantity then
    raise exception 'You entered % units, but only % are in stock for %. Please enter % or fewer, or update your stock first.',
      p_total_quantity, v_prod.stock_quantity, v_prod.name, v_prod.stock_quantity
      using errcode = 'P0001';
  end if;

  update public.vendor_menu_items
  set stock_quantity = stock_quantity - p_total_quantity,
      updated_at = now()
  where id = p_product_id;

  v_starts_at := coalesce(p_starts_at, now());
  v_ends_at := coalesce(p_ends_at, now() + interval '6 hours');

  insert into public.food_drops (
    vendor_id, product_id, title, description, drop_price, original_price,
    total_quantity, remaining_quantity, max_quantity_per_customer, starts_at, ends_at, status
  )
  values (
    p_vendor_id, p_product_id, trim(p_title), p_description, p_drop_price, p_original_price,
    p_total_quantity, p_total_quantity, p_max_quantity_per_customer, v_starts_at, v_ends_at, 'active'
  )
  returning * into v_drop;

  return v_drop;
end;
$$;

grant execute on function public.create_food_drop_with_stock(uuid, uuid, text, numeric, numeric, int, timestamptz, timestamptz, text, int) to authenticated;

-- 4. Update update_food_drop_with_stock to validate max_quantity_per_customer as well
drop function if exists public.update_food_drop_with_stock(uuid, text, numeric, int);

create or replace function public.update_food_drop_with_stock(
  p_drop_id uuid,
  p_title text default null,
  p_drop_price numeric default null,
  p_new_quantity int default null,
  p_max_quantity_per_customer int default null
)
returns public.food_drops
language plpgsql
security definer
set search_path = public
as $$
declare
  v_drop public.food_drops;
  v_prod record;
  v_claimed int;
  v_diff int;
  v_new_remaining int;
  v_effective_total int;
  v_effective_limit int;
begin
  select * into v_drop
  from public.food_drops
  where id = p_drop_id
  for update;

  if v_drop.id is not null and not public.food_drop_caller_may_manage(v_drop.vendor_id) then
    raise exception 'You can only manage Food Drops for your own store.' using errcode = '42501';
  end if;
  if v_drop.id is null then
    raise exception 'Food Drop not found.' using errcode = 'P0002';
  end if;

  if p_new_quantity is not null then
    if p_new_quantity <= 0 then
      raise exception 'Units available must be at least 1.' using errcode = '22023';
    end if;
    v_claimed := v_drop.total_quantity - v_drop.remaining_quantity;
    if p_new_quantity < v_claimed then
      raise exception 'Cannot reduce units below % already purchased by customers.', v_claimed using errcode = 'P0001';
    end if;

    select id, name, stock_quantity into v_prod
    from public.vendor_menu_items
    where id = v_drop.product_id
    for update;

    v_diff := p_new_quantity - v_drop.total_quantity;
    if v_diff > 0 then
      if v_diff > coalesce(v_prod.stock_quantity, 0) then
        raise exception 'You entered % units, but only % more are in stock for %. Please enter % or fewer, or update your stock first.',
          p_new_quantity, coalesce(v_prod.stock_quantity, 0), v_prod.name, (v_drop.total_quantity + coalesce(v_prod.stock_quantity, 0))
          using errcode = 'P0001';
      end if;
      update public.vendor_menu_items
      set stock_quantity = stock_quantity - v_diff, updated_at = now()
      where id = v_drop.product_id;
    elsif v_diff < 0 then
      update public.vendor_menu_items
      set stock_quantity = stock_quantity + (-v_diff), updated_at = now()
      where id = v_drop.product_id;
    end if;
    v_new_remaining := v_drop.remaining_quantity + v_diff;
    v_effective_total := p_new_quantity;
  else
    v_new_remaining := v_drop.remaining_quantity;
    v_effective_total := v_drop.total_quantity;
  end if;

  v_effective_limit := coalesce(p_max_quantity_per_customer, v_drop.max_quantity_per_customer, v_effective_total);
  if v_effective_limit <= 0 then
    raise exception 'Maximum quantity per customer must be at least 1.' using errcode = '22023';
  end if;
  if v_effective_limit > v_effective_total then
    raise exception 'Maximum quantity per customer (%) cannot exceed total Food Drop stock (%).',
      v_effective_limit, v_effective_total
      using errcode = '22023';
  end if;

  update public.food_drops
  set title = coalesce(trim(p_title), title),
      drop_price = coalesce(p_drop_price, drop_price),
      total_quantity = v_effective_total,
      remaining_quantity = v_new_remaining,
      max_quantity_per_customer = v_effective_limit,
      updated_at = now()
  where id = p_drop_id
  returning * into v_drop;

  return v_drop;
end;
$$;

grant execute on function public.update_food_drop_with_stock(uuid, text, numeric, int, int) to authenticated;

-- 5. Enforce per-customer limit inside claim_food_drop & claim_food_drops as well
create or replace function public.claim_food_drop(p_drop_id uuid, p_quantity int)
returns public.food_drop_claims
language plpgsql
security definer
set search_path = public
as $$
declare
  v_drop public.food_drops;
  v_claim public.food_drop_claims;
  v_prior int := 0;
  v_limit int;
begin
  if auth.uid() is null then
    raise exception 'Sign in required' using errcode = '28000';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Quantity must be positive' using errcode = '22023';
  end if;

  select * into v_drop
  from public.food_drops
  where id = p_drop_id
  for update;

  if v_drop.id is null or v_drop.status <> 'active' or clock_timestamp() < v_drop.starts_at or clock_timestamp() >= v_drop.ends_at then
    raise exception 'This Food Drop is no longer available' using errcode = 'P0001';
  end if;

  v_limit := greatest(1, coalesce(v_drop.max_quantity_per_customer, v_drop.total_quantity, 1));
  select coalesce(sum(quantity), 0) into v_prior
  from public.food_drop_claims
  where drop_id = p_drop_id and customer_id = auth.uid();

  if v_prior + p_quantity > v_limit then
    raise exception 'You can purchase a maximum of % unit(s) per Food Drop.', v_limit using errcode = 'P0001';
  end if;

  if coalesce(v_drop.remaining_quantity, 0) < p_quantity then
    raise exception 'This Food Drop is no longer available' using errcode = 'P0001';
  end if;

  update public.food_drops
  set remaining_quantity = remaining_quantity - p_quantity,
      updated_at = now()
  where id = p_drop_id;

  insert into public.food_drop_claims (drop_id, customer_id, quantity, unit_price, total_price)
  values (p_drop_id, auth.uid(), p_quantity, v_drop.drop_price, v_drop.drop_price * p_quantity)
  returning * into v_claim;

  return v_claim;
end;
$$;

create or replace function public.claim_food_drops(p_drop_ids uuid[], p_quantities int[])
returns setof public.food_drop_claims
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int := coalesce(array_length(p_drop_ids, 1), 0);
  v_index int;
  v_drop public.food_drops;
  v_claim public.food_drop_claims;
  v_prior int := 0;
  v_limit int;
begin
  if auth.uid() is null then
    raise exception 'Sign in required' using errcode = '28000';
  end if;
  if v_count <> coalesce(array_length(p_quantities, 1), 0) then
    raise exception 'Drop IDs and quantities must have the same length' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_quantities) as q(quantity) where q.quantity is null or q.quantity <= 0) then
    raise exception 'Quantity must be positive' using errcode = '22023';
  end if;

  for v_index in 1..v_count loop
    select * into v_drop
    from public.food_drops
    where id = p_drop_ids[v_index]
    for update;

    if v_drop.id is null or v_drop.status <> 'active' or clock_timestamp() < v_drop.starts_at or clock_timestamp() >= v_drop.ends_at then
      raise exception 'Food Drops are no longer available' using errcode = 'P0001';
    end if;

    v_limit := greatest(1, coalesce(v_drop.max_quantity_per_customer, v_drop.total_quantity, 1));
    select coalesce(sum(quantity), 0) into v_prior
    from public.food_drop_claims
    where drop_id = p_drop_ids[v_index] and customer_id = auth.uid();

    if v_prior + p_quantities[v_index] > v_limit then
      raise exception 'You can purchase a maximum of % unit(s) per Food Drop.', v_limit using errcode = 'P0001';
    end if;

    if coalesce(v_drop.remaining_quantity, 0) < p_quantities[v_index] then
      raise exception 'Food Drops are no longer available' using errcode = 'P0001';
    end if;

    update public.food_drops
    set remaining_quantity = remaining_quantity - p_quantities[v_index],
        updated_at = now()
    where id = p_drop_ids[v_index];

    insert into public.food_drop_claims (drop_id, customer_id, quantity, unit_price, total_price)
    values (p_drop_ids[v_index], auth.uid(), p_quantities[v_index], v_drop.drop_price, v_drop.drop_price * p_quantities[v_index])
    returning * into v_claim;
    return next v_claim;
  end loop;
  return;
end;
$$;

-- 6. Atomic payment-confirmation stock deduction & idempotency guard for Food Drop orders.
--    Called strictly by backend payment confirmation (Razorpay verify / webhook / mark_paid).
--    Never deducts stock on Preorder, cart sync, or checkout initiation.
create or replace function public.finalize_food_drop_order_payment(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_sched_drop_id uuid;
  v_rec record;
  v_drop public.food_drops;
  v_prior int := 0;
  v_limit int;
  v_already boolean := false;
  v_deducted int := 0;
begin
  select o.id, o.customer_id, o.status, o.food_drop_id, o.schedule_id
  into v_order
  from public.orders o
  where o.id = p_order_id
  for update;

  if v_order.id is null then
    return jsonb_build_object('ok', false, 'reason', 'order_not_found', 'message', 'Order not found.');
  end if;

  if v_order.schedule_id is not null then
    select ps.food_drop_id into v_sched_drop_id
    from public.product_schedules ps
    where ps.id = v_order.schedule_id;
  end if;

  -- Aggregate requested Food Drop quantities for this order in deterministic drop_id order (deadlock-safe)
  for v_rec in
    with item_drops as (
      select
        coalesce(oi.food_drop_id, v_order.food_drop_id, v_sched_drop_id) as drop_id,
        greatest(1, coalesce(oi.quantity, 1))::int as qty
      from public.order_items oi
      where oi.order_id = p_order_id
        and coalesce(oi.food_drop_id, v_order.food_drop_id, v_sched_drop_id) is not null
    )
    select drop_id, sum(qty)::int as total_qty
    from item_drops
    group by drop_id
    order by drop_id
  loop
    -- Idempotency check: repeated payment callback for the same order never deducts twice
    select exists(
      select 1 from public.food_drop_claims fdc
      where fdc.order_id = p_order_id and fdc.drop_id = v_rec.drop_id
    ) into v_already;

    if v_already then
      continue;
    end if;

    select * into v_drop
    from public.food_drops
    where id = v_rec.drop_id
    for update;

    if v_drop.id is null or v_drop.status <> 'active' then
      raise exception 'FOOD_DROP_UNAVAILABLE: This Food Drop is no longer active.';
    end if;

    v_limit := greatest(1, coalesce(v_drop.max_quantity_per_customer, v_drop.total_quantity, 1));
    select coalesce(sum(fdc.quantity), 0) into v_prior
    from public.food_drop_claims fdc
    where fdc.drop_id = v_rec.drop_id
      and fdc.customer_id = v_order.customer_id
      and (fdc.order_id is null or fdc.order_id <> p_order_id);

    if v_prior + v_rec.total_qty > v_limit then
      raise exception 'FOOD_DROP_LIMIT_EXCEEDED: You can purchase a maximum of % unit(s) per Food Drop.', v_limit;
    end if;

    if coalesce(v_drop.remaining_quantity, 0) < v_rec.total_qty then
      if coalesce(v_drop.remaining_quantity, 0) <= 0 then
        raise exception 'FOOD_DROP_SOLD_OUT: This Food Drop is sold out.';
      end if;
      raise exception 'FOOD_DROP_INSUFFICIENT_STOCK: Only % unit(s) left in this Food Drop.', v_drop.remaining_quantity;
    end if;

    update public.food_drops
    set remaining_quantity = remaining_quantity - v_rec.total_qty,
        updated_at = now()
    where id = v_rec.drop_id;

    insert into public.food_drop_claims (drop_id, customer_id, order_id, quantity, unit_price, total_price)
    values (
      v_rec.drop_id,
      v_order.customer_id,
      p_order_id,
      v_rec.total_qty,
      v_drop.drop_price,
      v_drop.drop_price * v_rec.total_qty
    )
    on conflict (order_id, drop_id) where order_id is not null do nothing;

    v_deducted := v_deducted + v_rec.total_qty;
  end loop;

  return jsonb_build_object('ok', true, 'deductedUnits', v_deducted);
exception
  when others then
    if sqlerrm like 'FOOD_DROP_LIMIT_EXCEEDED:%' then
      return jsonb_build_object('ok', false, 'reason', 'limit_exceeded', 'message', trim(substring(sqlerrm from 'FOOD_DROP_LIMIT_EXCEEDED:(.*)')));
    elsif sqlerrm like 'FOOD_DROP_SOLD_OUT:%' then
      return jsonb_build_object('ok', false, 'reason', 'sold_out', 'message', trim(substring(sqlerrm from 'FOOD_DROP_SOLD_OUT:(.*)')));
    elsif sqlerrm like 'FOOD_DROP_INSUFFICIENT_STOCK:%' then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_stock', 'message', trim(substring(sqlerrm from 'FOOD_DROP_INSUFFICIENT_STOCK:(.*)')));
    elsif sqlerrm like 'FOOD_DROP_UNAVAILABLE:%' then
      return jsonb_build_object('ok', false, 'reason', 'unavailable', 'message', trim(substring(sqlerrm from 'FOOD_DROP_UNAVAILABLE:(.*)')));
    end if;
    raise;
end;
$$;

revoke all on function public.finalize_food_drop_order_payment(uuid) from public, anon, authenticated;
grant execute on function public.finalize_food_drop_order_payment(uuid) to service_role;

notify pgrst, 'reload schema';

commit;
