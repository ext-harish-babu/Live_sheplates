-- V9_43: (1) vendor campaign requests are kept in the database, so the Super Admin sees them on any device;
--        (2) a verified vendor's business category changes only through a request that Operations or the Super Admin approves.
-- Safe to run more than once.

create table if not exists public.campaign_requests (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  vendor_name text not null default '',
  contact_email text,
  campaign_name text not null check (char_length(campaign_name) between 1 and 120),
  offer text not null check (char_length(offer) between 1 and 300),
  audience text not null default '' check (char_length(audience) <= 200),
  channel text not null default '' check (char_length(channel) <= 60),
  notes text check (notes is null or char_length(notes) <= 1000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  admin_note text check (admin_note is null or char_length(admin_note) <= 500),
  created_by uuid references auth.users(id) on delete set null,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists campaign_requests_vendor_idx on public.campaign_requests (vendor_id, created_at desc);
create index if not exists campaign_requests_pending_idx on public.campaign_requests (created_at desc) where status = 'pending';

alter table public.campaign_requests enable row level security;
-- Reads only: the vendor sees its own requests, the Super Admin sees all. Every write goes through the server (/api/commerce),
-- which checks the role, takes the vendor name from the database and sends the notifications.
drop policy if exists campaign_requests_read on public.campaign_requests;
create policy campaign_requests_read on public.campaign_requests for select to authenticated
  using (public.owns_vendor(vendor_id) or coalesce(public.current_app_role()::text, '') = 'admin');
revoke insert, update, delete on public.campaign_requests from anon, authenticated;
grant select on public.campaign_requests to authenticated;
-- the server routes use the service role; a table made by supabase_admin does not get it by default on self-hosted databases
grant select, insert, update, delete on public.campaign_requests to service_role;
grant all on public.campaign_requests to postgres;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'dev_readonly') then execute 'grant select on public.campaign_requests to dev_readonly'; end if;
end $$;

create or replace function public.guard_vendor_category() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and coalesce(public.current_app_role()::text, '') = 'vendor' and old.verification_status = 'verified' then
    new.category := old.category;
  end if;
  return new;
end;
$$;

drop trigger if exists vendors_category_guard on public.vendors;
create trigger vendors_category_guard
  before update on public.vendors
  for each row execute function public.guard_vendor_category();
