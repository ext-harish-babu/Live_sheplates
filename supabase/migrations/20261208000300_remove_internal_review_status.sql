drop trigger if exists support_tickets_sensitive_status_guard on public.support_tickets;

update public.support_tickets
set status = 'in_progress', updated_at = now()
where status = 'internal_review';

alter table public.support_tickets
  drop constraint if exists support_tickets_status_check;

alter table public.support_tickets
  add constraint support_tickets_status_check
  check (status in ('open', 'in_progress', 'waiting_on_user', 'awaiting_approval', 'rejected', 'resolved', 'closed'));

update public.support_tickets t
set status = 'rejected', updated_at = now()
from public.support_ticket_review_feedback f
where f.ticket_id = t.id and t.status = 'in_progress';

create or replace function public.guard_sensitive_ticket_status()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := coalesce(public.current_app_role()::text, '');
  v_sensitive boolean := old.is_sensitive or new.is_sensitive;
begin
  if old.is_sensitive and not new.is_sensitive then
    raise exception 'A sensitive ticket cannot be changed back to non-sensitive';
  end if;

  if not old.is_sensitive and new.is_sensitive then
    if v_role <> 'operations' then
      raise exception 'Only Operations can mark a ticket sensitive';
    end if;
    if new.status in ('resolved', 'closed') then
      raise exception 'Resolved tickets cannot be marked sensitive';
    end if;
  end if;

  if v_sensitive and new.status is distinct from old.status then
    if old.status = 'rejected' then
      raise exception 'Rejected tickets are final and cannot be reopened';
    end if;
    if v_role = 'operations' then
      if old.status = 'awaiting_approval' then
        raise exception 'Only Admin can review a ticket awaiting approval';
      end if;
      if new.status = 'rejected' then
        raise exception 'Only Admin can reject a sensitive ticket';
      end if;
      if new.status in ('awaiting_approval', 'resolved', 'closed') then
        if new.status in ('resolved', 'closed') then
          raise exception 'Sensitive tickets must be approved by Admin before resolution';
        end if;
      end if;
    elsif v_role = 'admin' then
      if new.status in ('resolved', 'closed') and old.status <> 'awaiting_approval' then
        raise exception 'Sensitive tickets must be awaiting approval before resolution';
      end if;
      if old.status = 'awaiting_approval' and new.status not in ('resolved', 'closed', 'rejected') then
        raise exception 'Admin must approve or reject a ticket awaiting approval';
      end if;
    else
      raise exception 'Only Operations or Admin can change a sensitive ticket status';
    end if;
  end if;

  return new;
end;
$$;

create trigger support_tickets_sensitive_status_guard
  before update of status, is_sensitive on public.support_tickets
  for each row execute function public.guard_sensitive_ticket_status();

drop function if exists public.operations_move_ticket_to_internal_review(uuid);

create or replace function public.operations_submit_sensitive_ticket_for_approval(p_ticket_id uuid, p_remarks text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ticket record;
  v_approval public.support_ticket_approvals%rowtype;
  v_remarks text := left(trim(coalesce(p_remarks, '')), 1000);
begin
  if coalesce(public.current_app_role()::text, '') <> 'operations' then
    raise exception 'Only Operations can submit tickets for Admin approval';
  end if;
  if v_remarks = '' then raise exception 'Resolution remarks are required'; end if;

  select t.creator_role::text as creator_role, t.category, t.vendor_id, t.status, t.is_sensitive
    into v_ticket
    from public.support_tickets t
    where t.id = p_ticket_id
    for update;
  if not found then raise exception 'Ticket not found'; end if;
  if not public.staff_sees_ticket(v_ticket.creator_role, v_ticket.category, v_ticket.vendor_id) then
    raise exception 'You do not have access to this ticket';
  end if;
  if not v_ticket.is_sensitive then raise exception 'Mark this ticket sensitive before submitting it'; end if;
  if v_ticket.status in ('resolved', 'closed', 'awaiting_approval', 'rejected') then
    raise exception 'This ticket cannot be submitted for Admin approval';
  end if;

  select * into v_approval
    from public.support_ticket_approvals a
    where a.ticket_id = p_ticket_id
    for update;
  if not found then raise exception 'Sensitive ticket approval record is missing'; end if;

  update public.support_ticket_approvals
    set operations_proposed_remarks = v_remarks,
        rejection_remarks = null,
        approval_submitted_at = now(),
        approval_submitted_by = auth.uid(),
        rejected_at = null,
        rejected_by = null,
        updated_at = now()
    where ticket_id = p_ticket_id;
  delete from public.support_ticket_review_feedback where ticket_id = p_ticket_id;
  update public.support_tickets set status = 'awaiting_approval', updated_at = now() where id = p_ticket_id;
end;
$$;

create or replace function public.admin_reject_sensitive_ticket(p_ticket_id uuid, p_remarks text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ticket record;
  v_approval public.support_ticket_approvals%rowtype;
  v_remarks text := left(trim(coalesce(p_remarks, '')), 1000);
begin
  if coalesce(public.current_app_role()::text, '') <> 'admin' then
    raise exception 'Only Admin can reject a sensitive ticket';
  end if;
  if v_remarks = '' then raise exception 'Rejection remarks are required'; end if;

  select t.creator_role::text as creator_role, t.category, t.vendor_id, t.status, t.is_sensitive
    into v_ticket
    from public.support_tickets t
    where t.id = p_ticket_id
    for update;
  if not found then raise exception 'Ticket not found'; end if;
  if not public.staff_sees_ticket(v_ticket.creator_role, v_ticket.category, v_ticket.vendor_id) then
    raise exception 'You do not have access to this ticket';
  end if;
  if v_ticket.status <> 'awaiting_approval' or not v_ticket.is_sensitive then
    raise exception 'Ticket is not awaiting sensitive-ticket approval';
  end if;

  select * into v_approval
    from public.support_ticket_approvals a
    where a.ticket_id = p_ticket_id
    for update;
  if not found then raise exception 'Sensitive ticket approval record is missing'; end if;

  update public.support_ticket_approvals
    set rejection_remarks = v_remarks,
        rejected_at = now(),
        rejected_by = auth.uid(),
        updated_at = now()
    where ticket_id = p_ticket_id;
  insert into public.support_ticket_review_feedback (ticket_id, rejection_remarks, rejected_at, rejected_by, updated_at)
    values (p_ticket_id, v_remarks, now(), auth.uid(), now())
    on conflict (ticket_id) do update set rejection_remarks = excluded.rejection_remarks,
      rejected_at = excluded.rejected_at, rejected_by = excluded.rejected_by, updated_at = excluded.updated_at;
  update public.support_tickets set status = 'rejected', updated_at = now() where id = p_ticket_id;
end;
$$;

revoke all on function public.guard_sensitive_ticket_status() from public, anon, authenticated;
revoke all on function public.operations_submit_sensitive_ticket_for_approval(uuid, text) from public, anon;
revoke all on function public.admin_reject_sensitive_ticket(uuid, text) from public, anon;
grant execute on function public.operations_submit_sensitive_ticket_for_approval(uuid, text) to authenticated;
grant execute on function public.admin_reject_sensitive_ticket(uuid, text) to authenticated;

notify pgrst, 'reload schema';
