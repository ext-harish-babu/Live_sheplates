-- Optional Two-Way Chat in Ticket Centre
-- Adds communication_method ('standard' | 'chat'), chat request/enable tracking,
-- message metadata (sender_role, message_kind), per-user read tracking, and secure RPCs.

alter table public.support_tickets
  add column if not exists communication_method text not null default 'standard'
    check (communication_method in ('standard', 'chat')),
  add column if not exists chat_requested boolean not null default false,
  add column if not exists chat_requested_at timestamptz,
  add column if not exists chat_enabled_at timestamptz,
  add column if not exists chat_enabled_by uuid references public.profiles(id) on delete set null;

alter table public.support_ticket_messages
  add column if not exists sender_role text,
  add column if not exists message_kind text not null default 'description'
    check (message_kind in ('description', 'chat', 'resolution'));

create table if not exists public.support_ticket_reads (
  ticket_id uuid not null references public.support_tickets(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (ticket_id, user_id)
);

alter table public.support_ticket_reads enable row level security;

drop policy if exists ticket_reads_self on public.support_ticket_reads;
create policy ticket_reads_self on public.support_ticket_reads
  for all to authenticated
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (
      select 1
      from public.support_tickets t
      where t.id = support_ticket_reads.ticket_id
        and (
          t.created_by = auth.uid()
          or (t.vendor_id is not null and public.owns_vendor(t.vendor_id))
          or (
            public.current_app_role() in ('operations', 'admin')
            and public.staff_sees_ticket(t.creator_role::text, t.category, t.vendor_id)
          )
        )
    )
  );

revoke all on public.support_ticket_reads from public, anon, authenticated;
grant select, insert, update on public.support_ticket_reads to authenticated;

-- Prevent direct table inserts of 'chat' messages when chat is disabled or ticket is closed.
drop policy if exists ticket_messages_scoped_insert on public.support_ticket_messages;
create policy ticket_messages_scoped_insert on public.support_ticket_messages
  for insert to authenticated
  with check (
    author_id = auth.uid()
    and exists (
      select 1
      from public.support_tickets t
      where t.id = support_ticket_messages.ticket_id
        and (
          t.created_by = auth.uid()
          or (t.vendor_id is not null and public.owns_vendor(t.vendor_id))
          or (
            public.current_app_role() in ('operations', 'admin')
            and public.staff_sees_ticket(t.creator_role::text, t.category, t.vendor_id)
          )
        )
        and (
          support_ticket_messages.message_kind <> 'chat'
          or (
            t.communication_method = 'chat'
            and t.status not in ('resolved', 'closed', 'rejected')
          )
        )
    )
  );

create or replace function public.request_ticket_chat_support(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ticket public.support_tickets%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select * into v_ticket
  from public.support_tickets
  where id = p_ticket_id
  for update;

  if not found then
    raise exception 'Ticket not found';
  end if;

  if v_ticket.created_by <> auth.uid()
     and not (v_ticket.vendor_id is not null and public.owns_vendor(v_ticket.vendor_id)) then
    raise exception 'Only the ticket creator can request chat support';
  end if;

  if v_ticket.status in ('resolved', 'closed', 'rejected') then
    raise exception 'Chat support cannot be requested on a closed ticket';
  end if;

  if v_ticket.communication_method = 'chat' then
    return;
  end if;

  update public.support_tickets
  set chat_requested = true,
      chat_requested_at = coalesce(chat_requested_at, now()),
      updated_at = now()
  where id = p_ticket_id;

  if v_ticket.assigned_to is not null then
    insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
    values (
      v_ticket.assigned_to,
      'support_ticket',
      'Chat support requested',
      format('%s requested two-way chat on ticket %s.', coalesce(v_ticket.creator_role::text, 'User'), v_ticket.ticket_number),
      'support_ticket',
      p_ticket_id::text
    );
  end if;
end;
$$;

create or replace function public.enable_ticket_chat_support(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ticket public.support_tickets%rowtype;
  v_role text := coalesce(public.current_app_role()::text, '');
begin
  if auth.uid() is null or v_role not in ('operations', 'admin') then
    raise exception 'Only Operations or Admin can enable chat support';
  end if;

  select * into v_ticket
  from public.support_tickets
  where id = p_ticket_id
  for update;

  if not found then
    raise exception 'Ticket not found';
  end if;

  if not public.staff_sees_ticket(v_ticket.creator_role::text, v_ticket.category, v_ticket.vendor_id) then
    raise exception 'You do not have permission to manage this ticket';
  end if;

  if v_ticket.status in ('resolved', 'closed', 'rejected') then
    raise exception 'Chat support cannot be enabled on a closed ticket';
  end if;

  if v_ticket.communication_method = 'chat' then
    return;
  end if;

  update public.support_tickets
  set communication_method = 'chat',
      chat_enabled_at = now(),
      chat_enabled_by = auth.uid(),
      updated_at = now()
  where id = p_ticket_id;

  insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
  values (
    v_ticket.created_by,
    'support_ticket',
    'Chat support enabled',
    format('Two-way chat is now enabled on ticket %s.', v_ticket.ticket_number),
    'support_ticket',
    p_ticket_id::text
  );
end;
$$;

create or replace function public.send_ticket_chat_message(p_ticket_id uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ticket public.support_tickets%rowtype;
  v_role text := coalesce(public.current_app_role()::text, '');
  v_clean text := left(btrim(coalesce(p_body, '')), 4000);
  v_msg_id uuid;
  v_is_creator boolean := false;
  v_is_staff boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if length(v_clean) = 0 then
    raise exception 'Message cannot be empty';
  end if;

  select * into v_ticket
  from public.support_tickets
  where id = p_ticket_id
  for update;

  if not found then
    raise exception 'Ticket not found';
  end if;

  v_is_creator := v_ticket.created_by = auth.uid()
    or (v_ticket.vendor_id is not null and public.owns_vendor(v_ticket.vendor_id));
  v_is_staff := v_role in ('operations', 'admin')
    and public.staff_sees_ticket(v_ticket.creator_role::text, v_ticket.category, v_ticket.vendor_id);

  if not v_is_creator and not v_is_staff then
    raise exception 'You do not have permission to message on this ticket';
  end if;

  if v_ticket.communication_method <> 'chat' then
    raise exception 'Two-way chat is not enabled for this ticket';
  end if;

  if v_ticket.status in ('resolved', 'closed', 'rejected') then
    raise exception 'This ticket is closed and can no longer receive chat messages';
  end if;

  insert into public.support_ticket_messages (ticket_id, author_id, sender_role, message_kind, body)
  values (p_ticket_id, auth.uid(), nullif(v_role, ''), 'chat', v_clean)
  returning id into v_msg_id;

  update public.support_tickets
  set updated_at = now()
  where id = p_ticket_id;

  insert into public.support_ticket_reads (ticket_id, user_id, last_read_at)
  values (p_ticket_id, auth.uid(), now())
  on conflict (ticket_id, user_id)
  do update set last_read_at = excluded.last_read_at;

  if v_is_staff and v_ticket.created_by <> auth.uid() then
    insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
    values (
      v_ticket.created_by,
      'support_ticket',
      format('New reply on %s', v_ticket.ticket_number),
      left(v_clean, 180),
      'support_ticket',
      p_ticket_id::text
    );
  elsif not v_is_staff and v_ticket.assigned_to is not null and v_ticket.assigned_to <> auth.uid() then
    insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
    values (
      v_ticket.assigned_to,
      'support_ticket',
      format('New message on %s', v_ticket.ticket_number),
      left(v_clean, 180),
      'support_ticket',
      p_ticket_id::text
    );
  end if;

  return v_msg_id;
end;
$$;

create or replace function public.mark_ticket_chat_read(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return;
  end if;

  if not exists (
    select 1
    from public.support_tickets t
    where t.id = p_ticket_id
      and (
        t.created_by = auth.uid()
        or (t.vendor_id is not null and public.owns_vendor(t.vendor_id))
        or (
          public.current_app_role() in ('operations', 'admin')
          and public.staff_sees_ticket(t.creator_role::text, t.category, t.vendor_id)
        )
      )
  ) then
    return;
  end if;

  insert into public.support_ticket_reads (ticket_id, user_id, last_read_at)
  values (p_ticket_id, auth.uid(), now())
  on conflict (ticket_id, user_id)
  do update set last_read_at = excluded.last_read_at;
end;
$$;

revoke all on function public.request_ticket_chat_support(uuid) from public, anon;
grant execute on function public.request_ticket_chat_support(uuid) to authenticated;

revoke all on function public.enable_ticket_chat_support(uuid) from public, anon;
grant execute on function public.enable_ticket_chat_support(uuid) to authenticated;

revoke all on function public.send_ticket_chat_message(uuid, text) from public, anon;
grant execute on function public.send_ticket_chat_message(uuid, text) to authenticated;

revoke all on function public.mark_ticket_chat_read(uuid) from public, anon;
grant execute on function public.mark_ticket_chat_read(uuid) to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.support_ticket_messages;
exception when others then
  null;
end;
$$;

do $$
begin
  alter publication supabase_realtime add table public.support_tickets;
exception when others then
  null;
end;
$$;
