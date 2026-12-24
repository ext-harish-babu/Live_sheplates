-- Per-customer display preference only. Keep schedules, orders and charges intact.
begin;
create table if not exists public.past_schedule_dismissals (
  customer_id uuid not null references public.profiles(id) on delete cascade,
  schedule_id uuid not null references public.product_schedules(id) on delete cascade,
  dismissed_at timestamptz not null default now(),
  primary key (customer_id, schedule_id)
);
alter table public.past_schedule_dismissals enable row level security;
revoke all on public.past_schedule_dismissals from public, anon, authenticated;

-- Return one array (including an empty array), without REST row pagination.
create or replace function public.dismissed_past_schedule_ids()
returns uuid[] language sql stable security definer set search_path = '' as $$
  select array(select d.schedule_id from public.past_schedule_dismissals d
               where d.customer_id = auth.uid())
$$;

create or replace function public.dismiss_past_schedule(p_schedule_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  customer uuid := auth.uid();
  today_ist date := (now() at time zone 'Asia/Kolkata')::date;
begin
  -- Never accept a customer identifier from the client. Check the current
  -- schedule, even when the UI reconstructed its card from a paid order.
  if not exists (
    select 1 from public.product_schedules s
    where s.id = p_schedule_id and s.customer_id = customer
      and (s.status::text in ('closed', 'completed', 'cancelled', 'expired')
        or ((s.end_date is null or s.end_date < today_ist)
          and not exists (
            select 1 from public.orders o
            where o.schedule_id = s.id and o.customer_id = customer
              and o.status <> 'cancelled' and o.scheduled_date >= today_ist
              and exists (
                select 1 from public.payments p where p.order_id = o.id
                and lower(p.status::text) in ('paid','captured','success','succeeded')
              )
          )
        )
      )
  ) then
    raise exception 'Only your own past schedules can be removed.';
  end if;
  insert into public.past_schedule_dismissals(customer_id, schedule_id)
  values (customer, p_schedule_id) on conflict do nothing;
end;
$$;

revoke all on function public.dismissed_past_schedule_ids() from public, anon;
revoke all on function public.dismiss_past_schedule(uuid) from public, anon;
grant execute on function public.dismissed_past_schedule_ids() to authenticated;
grant execute on function public.dismiss_past_schedule(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
