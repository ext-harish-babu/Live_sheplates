-- V9_42: a new POS / outlet opens only after Operations or the Super Admin approves it.
-- Vendors may still edit their own outlet rows (existing row rules), but not the two switches that publish an outlet,
-- and not the store the outlet belongs to. Server routes (service key) and staff are not affected.
create or replace function public.guard_vendor_outlet_approval() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null or coalesce(public.current_app_role()::text, '') in ('operations', 'admin') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.active := false;
    new.open_today := false;
  else
    new.vendor_id := old.vendor_id;
    new.active := old.active;
    if not old.active then
      new.open_today := false;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists vendor_outlets_approval_guard on public.vendor_outlets;
create trigger vendor_outlets_approval_guard
  before insert or update on public.vendor_outlets
  for each row execute function public.guard_vendor_outlet_approval();
