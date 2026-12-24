-- Both admin writes and vendor requests use the same delivery channel.
begin;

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
