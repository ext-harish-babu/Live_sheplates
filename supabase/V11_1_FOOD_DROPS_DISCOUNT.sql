-- V11.1 — Food Drops Discount Redesign
-- 1. Adds optional custom discount image_url to public.food_drops.
-- 2. Updates set_food_drop_daily_window() trigger function so vendor-configured
--    custom starts_at and ends_at timestamps are preserved instead of being
--    overwritten with a fixed daily window.

alter table public.food_drops
  add column if not exists image_url text;

create or replace function public.set_food_drop_daily_window()
returns trigger
language plpgsql
as $$
declare
  v_local_now timestamp without time zone := now() at time zone 'Asia/Kolkata';
  v_local_open timestamp without time zone := date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '12 hours';
  v_local_close timestamp without time zone := date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '18 hours';
begin
  if new.starts_at is not null and new.ends_at is not null and new.ends_at > new.starts_at then
    return new;
  end if;
  if v_local_now >= v_local_open then
    new.starts_at := now();
  else
    new.starts_at := v_local_open at time zone 'Asia/Kolkata';
  end if;
  new.ends_at := v_local_close at time zone 'Asia/Kolkata';
  return new;
end;
$$;
