-- Apply after V9_2 and V9_43. Uploads go through the authenticated commerce route.
begin;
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
notify pgrst, 'reload schema';
commit;
