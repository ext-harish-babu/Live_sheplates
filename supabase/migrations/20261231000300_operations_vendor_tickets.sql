-- Keep created_by as the authenticated employee. vendor_id grants the owner
-- the existing ticket, chat, read tracking and final feedback permissions.
alter table public.support_tickets
  add column if not exists request_source text,
  add column if not exists ticket_vendor_name text;

create or replace function public.search_ticket_vendors(p_query text)
returns table (id uuid, vendor_name text, business_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select v.id, coalesce(nullif(trim(p.full_name), ''), 'Vendor'), v.name
  from public.vendors v join public.profiles p on p.id = v.owner_id
  where public.current_app_role() = 'operations'
    and public.staff_gate('ticket_centre', 'read')
    and strpos(lower(concat_ws(' ', p.full_name, v.name, v.id)), lower(trim(coalesce(p_query, '')))) > 0
  order by v.name, p.full_name, v.id limit 50
$$;

-- Only this transactional function can open Operations portal tickets.
drop policy if exists operations_ticket_via_rpc on public.support_tickets;
create policy operations_ticket_via_rpc on public.support_tickets as restrictive
  for insert to authenticated with check (
    request_source is null and ticket_vendor_name is null
    and (creator_role <> 'operations' or created_via <> 'portal')
  );

create or replace function public.create_operations_vendor_ticket(
  p_vendor uuid, p_source text, p_other text, p_category text, p_subject text,
  p_details text, p_method text, p_attachment_name text, p_attachment_path text
) returns public.support_tickets
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor uuid := auth.uid();
  recipient uuid;
  vendor_label text;
  source_label text := p_source;
  ticket public.support_tickets;
begin
  if actor is null or public.current_app_role() is distinct from 'operations'
     or not coalesce(public.staff_gate('ticket_centre','write')
       or public.staff_sees_ticket('operations', lower(p_category), p_vendor), false) then
    raise exception 'Operations ticket access required';
  end if;
  select v.owner_id, concat_ws(' — ', nullif(trim(p.full_name), ''), v.name)
    into recipient, vendor_label
    from public.vendors v join public.profiles p on p.id=v.owner_id
    where v.id=p_vendor for share of v;
  if recipient is null then raise exception 'Select a vendor with a portal account'; end if;
  if p_source is null or p_source not in ('Email','WhatsApp','Phone Call','In-Person','Other (specify)') then
    raise exception 'Select how the request was received';
  end if;
  if p_source='Other (specify)' then
    if length(trim(coalesce(p_other,''))) not between 1 and 120 then
      raise exception 'Specify how the request was received';
    end if;
    source_label := 'Other — ' || trim(p_other);
  end if;
  if nullif(trim(p_subject),'') is null or nullif(trim(p_details),'') is null
    or nullif(trim(p_category),'') is null or p_method is null or p_method not in ('chat','standard') then
    raise exception 'Complete all required ticket fields';
  end if;
  if p_attachment_path is not null and (split_part(p_attachment_path,'/',1) <> actor::text
      or not exists (select from storage.objects where bucket_id='ticket-attachments' and name=p_attachment_path)) then
    raise exception 'Invalid ticket attachment';
  end if;

  insert into public.support_tickets (
    created_by,creator_role,vendor_id,ticket_vendor_name,request_source,category,subject,
    communication_method,chat_enabled_at,chat_enabled_by
  ) values (
    actor,'operations',p_vendor,vendor_label,source_label,lower(p_category),left(trim(p_subject),200),
    p_method,case when p_method='chat' then now() end,case when p_method='chat' then actor end
  ) returning * into ticket;
  insert into public.support_ticket_messages
    (ticket_id,author_id,sender_role,message_kind,body,attachment_name,attachment_path)
    values (ticket.id,actor,'operations','description',left(trim(p_details),4000),p_attachment_name,p_attachment_path);
  insert into public.notifications (recipient_id,kind,title,body,entity_type,entity_id)
    values (recipient,'ticket','Operations opened a ticket on your behalf',
      ticket.ticket_number || ' — ' || ticket.subject, 'ticket',ticket.id::text);
  return ticket;
end;
$$;

revoke all on function public.search_ticket_vendors(text) from public, anon;
grant execute on function public.search_ticket_vendors(text) to authenticated;
revoke all on function public.create_operations_vendor_ticket(uuid,text,text,text,text,text,text,text,text) from public, anon;
grant execute on function public.create_operations_vendor_ticket(uuid,text,text,text,text,text,text,text,text) to authenticated;

-- Only expose the attachment placed on this ticket by its Operations creator.
drop policy if exists ticket_vendor_attachment_read on storage.objects;
create policy ticket_vendor_attachment_read on storage.objects for select to authenticated using (
  bucket_id='ticket-attachments' and exists (
    select from public.support_ticket_messages m join public.support_tickets t on t.id=m.ticket_id
    where t.request_source is not null and t.creator_role='operations'
      and public.owns_vendor(t.vendor_id) and m.author_id=t.created_by
      and m.message_kind='description' and m.attachment_path=storage.objects.name
      and split_part(m.attachment_path,'/',1)=t.created_by::text
  )
);

notify pgrst, 'reload schema';
