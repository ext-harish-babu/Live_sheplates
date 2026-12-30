create table if not exists public.vendor_subscription_offers (
  code text primary key check (code in ('WELCOME2027','QUARTERPLUS1','HALFYEARPLUS2','ANNUALPLUS3')),
  active boolean not null default true,
  starts_on date,
  ends_on date,
  check (starts_on <= ends_on)
);
alter table public.vendor_subscription_offers enable row level security;
revoke all on public.vendor_subscription_offers from anon, authenticated;
grant select, update on public.vendor_subscription_offers to service_role;

insert into public.vendor_subscription_offers(code,starts_on,ends_on) values
 ('WELCOME2027','2026-12-24','2027-01-15'),
 ('QUARTERPLUS1',null,null), ('HALFYEARPLUS2',null,null), ('ANNUALPLUS3',null,null)
on conflict do nothing;

alter table public.vendor_subscription_payments
 add column if not exists offer_code text references public.vendor_subscription_offers(code);

-- The callback and webhook can race, including across different renewal links.
create unique index if not exists vendor_offer_paid_renewal_once
 on public.vendor_subscription_payments(vendor_id, renewal_for_expires_at)
 where status='paid' and change_type='renewal' and renewal_for_expires_at is not null;
revoke insert, update, delete on public.vendor_subscription_payments from anon, authenticated;
