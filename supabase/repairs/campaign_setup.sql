-- One-time SQL Editor bundle for projects missing campaign setup.
-- Campaign-only portion of V9_43, followed by V9_44 and V9_45.
begin;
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


-- Apply after V9_2 and V9_43. Uploads go through the authenticated commerce route.

alter table public.campaign_requests add column if not exists poster_path text;
alter table public.marketing_campaigns add column if not exists poster_path text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('campaign-posters', 'campaign-posters', false, 2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- AFTER lets a status-only upsert update an existing legacy row without requiring a new image.
create or replace function public.check_campaign_poster() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  if tg_op = 'UPDATE' and new.poster_path is not distinct from old.poster_path then
    return new;
  end if;
  if new.poster_path is null or not exists (
    select 1 from storage.objects where bucket_id = 'campaign-posters' and name = new.poster_path
  ) then
    raise exception 'Upload a campaign poster image.';
  end if;
  if new.poster_path not like 'admin/%' and not exists (
    select 1 from public.campaign_requests r where r.poster_path = new.poster_path and r.status = 'approved'
  ) then
    raise exception 'The vendor poster requires campaign approval.';
  end if;
  return new;
end;
$fn$;
drop trigger if exists campaign_poster_check on public.marketing_campaigns;
create trigger campaign_poster_check after insert or update of poster_path on public.marketing_campaigns
  for each row execute function public.check_campaign_poster();

drop policy if exists campaign_poster_read on storage.objects;
drop function if exists public.live_campaigns();
create or replace function public.live_campaigns()
returns table (
  id uuid, name text, headline text, subline text, offer text, emoji text, cta_label text,
  target_type text, target_value text, ends_at timestamptz, priority int, poster_path text
)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.headline, c.subline, c.offer, c.emoji, c.cta_label, c.target_type, c.target_value, c.ends_at, c.priority, c.poster_path
  from public.marketing_campaigns c
  where auth.uid() is not null
    and c.status = 'active'
    and (c.starts_at is null or c.starts_at <= now())
    and (c.ends_at is null or c.ends_at > now())
    and (
      c.segment = 'everyone'
      or (c.segment = 'new_customers' and not exists (select 1 from public.orders o where o.customer_id = auth.uid() and o.status <> 'cancelled'))
      or (c.segment = 'returning_customers' and exists (select 1 from public.orders o where o.customer_id = auth.uid() and o.status <> 'cancelled'))
    )
  order by c.priority desc, c.created_at desc
  limit 6
$$;
revoke all on function public.live_campaigns() from public, anon;
grant execute on function public.live_campaigns() to authenticated;

create policy campaign_poster_read on storage.objects for select to authenticated using (
  bucket_id = 'campaign-posters' and (
    public.current_app_role()::text = 'admin'
    or name in (select poster_path from public.live_campaigns())
  )
);



-- Both admin writes and vendor requests use the same delivery channel.


alter table public.marketing_campaigns alter column channel set default 'Homepage Banner';
update public.marketing_campaigns set channel = 'Homepage Banner'
  where channel is distinct from 'Homepage Banner';
alter table public.marketing_campaigns drop constraint if exists marketing_campaigns_homepage_only;
alter table public.marketing_campaigns add constraint marketing_campaigns_homepage_only
  check (channel is not distinct from 'Homepage Banner');

alter table public.campaign_requests alter column channel set default 'Homepage Banner';
update public.campaign_requests set channel = 'Homepage Banner'
  where channel is distinct from 'Homepage Banner';
alter table public.campaign_requests drop constraint if exists campaign_requests_homepage_only;
alter table public.campaign_requests add constraint campaign_requests_homepage_only
  check (channel is not distinct from 'Homepage Banner');




notify pgrst, 'reload schema';
commit;
