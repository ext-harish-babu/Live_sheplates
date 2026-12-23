-- Private profile details for a customer: photo, cover photo and gender. Only the owner can read or write them.
create table if not exists public.customer_profile_extras (
  user_id uuid primary key references auth.users(id) on delete cascade,
  photo text not null default '' check (length(photo) <= 400000),
  cover text not null default '' check (length(cover) <= 900000),
  gender text not null default '' check (gender in ('', 'Female', 'Male', 'Other', 'Prefer not to say')),
  updated_at timestamptz not null default now()
);

alter table public.customer_profile_extras enable row level security;

revoke all on public.customer_profile_extras from anon;
grant select, insert, update on public.customer_profile_extras to authenticated;

drop policy if exists customer_profile_extras_read_own on public.customer_profile_extras;
create policy customer_profile_extras_read_own on public.customer_profile_extras for select to authenticated using (user_id = auth.uid());
drop policy if exists customer_profile_extras_insert_own on public.customer_profile_extras;
create policy customer_profile_extras_insert_own on public.customer_profile_extras for insert to authenticated with check (user_id = auth.uid());
drop policy if exists customer_profile_extras_update_own on public.customer_profile_extras;
create policy customer_profile_extras_update_own on public.customer_profile_extras for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
