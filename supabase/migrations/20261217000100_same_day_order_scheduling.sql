-- Allow same-day orders and schedules in IST (Asia/Kolkata).
-- Previously, V9_28_FOOD_DROP_SAME_DAY_ORDERS.sql only allowed today's date for self_pickup,
-- and V3_UPGRADE.sql enforced `start_date > current_date` (UTC) on product_schedules.
-- The application API (/api/commerce) enforces the 4-hour IST slot lead-time and shop-open check.

create or replace function public.enforce_order_date() returns trigger
language plpgsql set search_path = public as $$
declare
  today_ist date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if tg_op = 'INSERT' or new.scheduled_date is distinct from old.scheduled_date then
    if new.scheduled_date is null or new.scheduled_date < today_ist then
      raise exception 'The delivery date cannot be in the past' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_enforce_order_date on public.orders;
create trigger orders_enforce_order_date before insert or update of scheduled_date on public.orders
  for each row execute function public.enforce_order_date();

-- Drop the legacy UTC `check (start_date > current_date)` on product_schedules if present,
-- and replace it with an IST trigger that allows today or future dates.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.product_schedules'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%start_date%'
  loop
    execute format('alter table public.product_schedules drop constraint if exists %I', c.conname);
  end loop;
end;
$$;

create or replace function public.enforce_schedule_start_date() returns trigger
language plpgsql set search_path = public as $$
declare
  today_ist date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if tg_op = 'INSERT' or new.start_date is distinct from old.start_date then
    if new.start_date is null or new.start_date < today_ist then
      raise exception 'The schedule start date cannot be in the past' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists schedules_enforce_start_date on public.product_schedules;
create trigger schedules_enforce_start_date before insert or update of start_date on public.product_schedules
  for each row execute function public.enforce_schedule_start_date();
