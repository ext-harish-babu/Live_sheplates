// Run with @electric-sql/pglite on NODE_PATH. No external database is used.
const {PGlite}=require('@electric-sql/pglite');
const read=p=>require('fs').readFileSync('supabase/'+p,'utf8');
const sql=read('V4_UPGRADE.sql'),pol=read('V9_33_STAFF_ACCESS.sql');
const db=new PGlite();
const script=`
create role anon;
create role authenticated;
create schema auth;
create schema storage;
create table storage.objects(bucket_id text,name text);
create type app_role as enum ('vendor','operations','admin','customer');
create table profiles(id uuid primary key,full_name text,role app_role);
create table vendors(id uuid primary key,owner_id uuid,name text);
create table notifications(recipient_id uuid,kind text,title text,body text,entity_type text,entity_id text);
create function auth.uid() returns uuid language sql stable as $$select current_setting('test.actor')::uuid$$;
create function current_app_role() returns app_role language sql stable security definer as $$select role from profiles where id=auth.uid()$$;
create function owns_vendor(uuid) returns bool language sql stable security definer as $$select exists(select from vendors where owner_id=auth.uid() and id=$1)$$;
create function staff_gate(text,text) returns bool language sql stable as $$select current_app_role() in ('operations','admin')$$;
create function staff_sees_ticket(text,text,uuid) returns bool language sql stable as $$select staff_gate('','')$$;
${sql.slice(sql.indexOf('create table if not exists public.support_tickets'),sql.indexOf('create table if not exists public.communication_outbox'))}

alter table support_tickets enable row level security;
alter table support_ticket_messages enable row level security;
alter table storage.objects enable row level security;
${pol.match(/create policy tickets_scoped_read[^;]+;/)[0]}
${pol.match(/create policy ticket_messages_scoped_read[^;]+;/)[0]}
${read('migrations/20261208000100_sensitive_ticket_approval.sql')}
${read('migrations/20261208000200_sensitive_ticket_resolution_visibility.sql')}
${read('migrations/20261208000300_remove_internal_review_status.sql')}
${read('migrations/20261208000400_ticket_rejection_feedback_visibility.sql')}
${read('migrations/20261208000500_finalize_rejected_sensitive_tickets.sql')}
${read('migrations/20261208000600_timestamp_ticket_numbers.sql')}
${read('migrations/20261211000100_ticket_two_way_chat.sql')}
${read('migrations/20261231000300_operations_vendor_tickets.sql')}
grant usage on schema auth,storage to authenticated;
grant select on support_tickets,support_ticket_messages,storage.objects to authenticated;
-- Isolated PostgreSQL fixture with mock auth.uid() reading test.actor.
insert into profiles values
  ('00000000-0000-0000-0000-000000000001','Staff','operations'),
  ('00000000-0000-0000-0000-000000000002','Asha','vendor'),
  ('00000000-0000-0000-0000-000000000003','Bela','vendor'),
  ('00000000-0000-0000-0000-000000000004','Admin','admin');
insert into vendors values
  ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','Kitchen'),
  ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000003','Bakes');
insert into storage.objects values ('ticket-attachments','00000000-0000-0000-0000-000000000001/test.pdf');
set role authenticated;
set test.actor='00000000-0000-0000-0000-000000000001';
do $$
declare t support_tickets;
begin
  assert (select count(*)=1 from search_ticket_vendors('ash') where business_name='Kitchen');
  begin
    perform create_operations_vendor_ticket('10000000-0000-0000-0000-000000000002','Other (specify)','  ','Order','Subject','Details','standard',null,null);
    raise exception 'Missing source accepted';
  exception when others then
    if sqlerrm <> 'Specify how the request was received' then raise; end if;
  end;
  t := create_operations_vendor_ticket('10000000-0000-0000-0000-000000000002','WhatsApp',null,'Order','Subject','Details','chat','test.pdf',auth.uid()||'/test.pdf');
  assert t.created_by=auth.uid() and t.ticket_number like 'TKT-%' and t.creator_role='operations';
  perform send_ticket_chat_message(t.id,'Staff reply');
end $$;
set test.actor='00000000-0000-0000-0000-000000000003';
do $$ begin
  assert not exists(select from support_tickets);
  assert not exists(select from support_ticket_messages);
  assert not exists(select from storage.objects);
  assert not exists(select from search_ticket_vendors(''));
end $$;
set test.actor='00000000-0000-0000-0000-000000000002';
do $$ begin
  assert exists(select from storage.objects);
  assert exists(select from support_ticket_messages where body='Staff reply');
  perform send_ticket_chat_message((select id from support_tickets),'Vendor reply');
end $$;
set test.actor='00000000-0000-0000-0000-000000000001';
select resolve_non_sensitive_support_ticket((select id from support_tickets),'Fixed');
set test.actor='00000000-0000-0000-0000-000000000004';
do $$ begin
  assert exists(select from support_tickets where request_source='WhatsApp' and ticket_vendor_name like 'Asha%Kitchen');
end $$;
set test.actor='00000000-0000-0000-0000-000000000002';
do $$ begin
  assert exists(select from support_tickets where status='resolved');
  assert exists(select from support_ticket_messages where body='Fixed');
  assert (select count(*)=2 from support_ticket_messages where message_kind='chat');
end $$;
reset role;
do $$ begin
  assert (select count(*)=1 from notifications where recipient_id=auth.uid() and entity_type='ticket');
end $$;

set test.actor='00000000-0000-0000-0000-000000000001';
set role authenticated;
do $$
declare t support_tickets;
begin
  t := create_operations_vendor_ticket('10000000-0000-0000-0000-000000000002','Other (specify)','Video call','Payment','Review','Details','standard',null,null);
  assert t.request_source like 'Other%Video call';
  perform operations_mark_ticket_sensitive(t.id);
  perform operations_submit_sensitive_ticket_for_approval(t.id,'Staff proposal');
end $$;
set test.actor='00000000-0000-0000-0000-000000000004';
select admin_approve_sensitive_ticket((select id from support_tickets where is_sensitive),'Final response');
set test.actor='00000000-0000-0000-0000-000000000002';
do $$ begin
  assert exists(select from support_ticket_messages where body='Final response');
  assert not exists(select from support_ticket_messages where body='Staff proposal');
end $$;
reset role;
`;
db.exec(script).then(async () => { console.log('Ticket database tests passed'); await db.close(); }).catch(e=>{console.error(e.message,e.where,script.slice(e.position-60,Number(e.position)+80));process.exitCode=1});