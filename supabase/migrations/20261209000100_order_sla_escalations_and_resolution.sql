-- Order SLA Enhancements: Operations-to-Admin escalations, independent resolution,
-- duplicate prevention, historical alert cleanup, and automatic milestone resolution.

create table if not exists public.order_sla_escalations (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.order_sla_alerts(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  vendor_name text not null,
  order_number text not null,
  current_order_status text not null,
  expected_order_status text not null,
  sla_breach_details text not null,
  sla_deadline_at timestamptz not null,
  sender_id uuid not null references public.profiles(id),
  sender_name text not null,
  remarks text not null check (char_length(trim(remarks)) between 1 and 2000),
  status text not null default 'pending_admin_review' check (status in ('pending_admin_review', 'resolved')),
  resolved_by uuid references public.profiles(id),
  resolved_by_name text,
  resolution_note text check (resolution_note is null or char_length(trim(resolution_note)) between 1 and 2000),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists order_sla_escalations_alert_idx
  on public.order_sla_escalations (alert_id, created_at desc);
create index if not exists order_sla_escalations_status_idx
  on public.order_sla_escalations (status, created_at desc);
create index if not exists order_sla_escalations_order_idx
  on public.order_sla_escalations (order_id, created_at desc);

create table if not exists public.order_sla_escalation_messages (
  id uuid primary key default gen_random_uuid(),
  escalation_id uuid not null references public.order_sla_escalations(id) on delete cascade,
  alert_id uuid not null references public.order_sla_alerts(id) on delete cascade,
  sender_id uuid not null references public.profiles(id),
  sender_role text not null check (sender_role in ('operations', 'admin')),
  sender_name text not null,
  message text not null check (char_length(trim(message)) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index if not exists order_sla_escalation_messages_escalation_idx
  on public.order_sla_escalation_messages (escalation_id, created_at asc);
create index if not exists order_sla_escalation_messages_alert_idx
  on public.order_sla_escalation_messages (alert_id, created_at asc);

alter table public.order_sla_escalations enable row level security;
alter table public.order_sla_escalation_messages enable row level security;
revoke all on public.order_sla_escalations, public.order_sla_escalation_messages from public, anon, authenticated;
grant select on public.order_sla_escalations, public.order_sla_escalation_messages to authenticated;
grant all on public.order_sla_escalations, public.order_sla_escalation_messages to service_role;

drop policy if exists order_sla_escalations_staff_read on public.order_sla_escalations;
create policy order_sla_escalations_staff_read on public.order_sla_escalations
  for select using (
    public.current_app_role() in ('operations', 'admin')
  );

drop policy if exists order_sla_escalation_messages_staff_read on public.order_sla_escalation_messages;
create policy order_sla_escalation_messages_staff_read on public.order_sla_escalation_messages
  for select using (
    public.current_app_role() in ('operations', 'admin')
  );

-- 1) Resolve any already-satisfied open alerts (retaining breach history).
update public.order_sla_alerts a
set status = 'resolved',
    resolved_at = coalesce(a.resolved_at, now())
from public.orders o
where a.order_id = o.id
  and a.status = 'open'
  and public.order_sla_milestone_satisfied(o.status::text, o.fulfilment_mode, a.milestone);

-- 2) Resolve orphaned alerts whose orders no longer exist.
update public.order_sla_alerts a
set status = 'resolved',
    resolved_at = coalesce(a.resolved_at, now())
where a.status = 'open'
  and not exists (select 1 from public.orders o where o.id = a.order_id);

-- 3) Supersede stale open alerts belonging to old historical orders (> 2 days past slot & > 7 days old)
--    that inflated open breach counts without active order progression.
update public.order_sla_alerts a
set status = 'superseded',
    resolved_at = coalesce(a.resolved_at, now())
from public.orders o
where a.order_id = o.id
  and a.status = 'open'
  and o.created_at < now() - interval '7 days'
  and coalesce(o.scheduled_date, (o.created_at at time zone 'Asia/Kolkata')::date)
      < ((now() at time zone 'Asia/Kolkata')::date - 2);

-- 4) Deduplicate any multiple open alerts for the same (order_id, milestone) before adding unique index.
with ranked as (
  select id,
         row_number() over (partition by order_id, milestone order by breached_at asc, created_at asc, id asc) as rn
  from public.order_sla_alerts
  where status = 'open'
)
update public.order_sla_alerts a
set status = 'superseded',
    resolved_at = coalesce(a.resolved_at, now())
from ranked r
where a.id = r.id and r.rn > 1;

create unique index if not exists order_sla_alerts_one_open_per_milestone_idx
  on public.order_sla_alerts (order_id, milestone)
  where status = 'open';

-- Harden raise_order_sla_alerts to strictly skip completed/cancelled orders and duplicate open milestone alerts.
create or replace function public.raise_order_sla_alerts(p_alerts jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  item jsonb;
  order_row public.orders;
  vendor_owner uuid;
  vendor_name text;
  alert_id uuid;
  milestone_value text;
  deadline_value timestamptz;
  milestone_label text;
  next_step text;
  created_count integer := 0;
begin
  if jsonb_typeof(coalesce(p_alerts, '[]'::jsonb)) <> 'array' then
    raise exception 'SLA alerts must be supplied as an array';
  end if;

  for item in select value from jsonb_array_elements(coalesce(p_alerts, '[]'::jsonb))
  loop
    milestone_value := item ->> 'milestone';
    deadline_value := (item ->> 'deadline_at')::timestamptz;
    if milestone_value not in ('accept', 'prepare', 'ready', 'dispatch', 'complete')
       or deadline_value is null or deadline_value > now() then
      continue;
    end if;

    select * into order_row
    from public.orders
    where id = (item ->> 'order_id')::uuid
    for update;
    if not found
       or lower(coalesce(order_row.status::text, '')) in ('delivered', 'completed', 'order_completed', 'cancelled', 'expired')
       or public.order_sla_milestone_satisfied(order_row.status::text, order_row.fulfilment_mode, milestone_value) then
      continue;
    end if;

    if exists (
      select 1 from public.order_sla_alerts a
      where a.order_id = order_row.id
        and a.milestone = milestone_value
        and a.status = 'open'
    ) then
      continue;
    end if;

    insert into public.order_sla_alerts (
      order_id, vendor_id, milestone, deadline_at, current_status
    ) values (
      order_row.id, order_row.vendor_id, milestone_value, deadline_value, order_row.status::text
    )
    on conflict do nothing
    returning id into alert_id;
    if alert_id is null then
      continue;
    end if;
    created_count := created_count + 1;

    select v.owner_id, v.name into vendor_owner, vendor_name
    from public.vendors v where v.id = order_row.vendor_id;

    milestone_label := case milestone_value
      when 'accept' then 'order acceptance'
      when 'prepare' then 'Preparing'
      when 'ready' then 'Ready'
      when 'dispatch' then case when order_row.fulfilment_mode = 'vendor_delivery' then 'Out for delivery' else 'pickup handover' end
      else case when order_row.fulfilment_mode = 'vendor_delivery' then 'Delivered' else 'Order Completed' end
    end;
    next_step := case milestone_value
      when 'accept' then 'Accept this order'
      when 'prepare' then 'Move the order to Preparing'
      when 'ready' then case when order_row.fulfilment_mode = 'vendor_delivery' then 'Mark the order Ready' else 'Mark the order Ready for pickup' end
      when 'dispatch' then case when order_row.fulfilment_mode = 'vendor_delivery' then 'Mark the order Out for delivery' else 'Record the pickup handover' end
      else case when order_row.fulfilment_mode = 'vendor_delivery' then 'Mark the order Delivered' else 'Complete the order after pickup' end
    end;

    insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
    select p.id, 'order_sla', 'Order SLA reminder',
      format('Order %s for %s missed its %s deadline. %s.', order_row.order_number, coalesce(vendor_name, 'the vendor'), milestone_label, next_step),
      'order_sla_alert', alert_id::text
    from public.profiles p
    where p.role = 'operations' and coalesce(p.staff_active, true);

    insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
    select p.id, 'order_sla', 'Operations: order SLA breach',
      format('Order %s for %s missed its %s deadline. Operations has been notified.', order_row.order_number, coalesce(vendor_name, 'the vendor'), milestone_label),
      'order_sla_alert', alert_id::text
    from public.profiles p
    where p.role = 'admin' and coalesce(p.staff_active, true);

    if vendor_owner is not null then
      insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
      values (
        vendor_owner,
        'order_sla',
        'Order deadline missed',
        format('Order %s missed its %s deadline. %s.', order_row.order_number, milestone_label, next_step),
        'order_sla_alert',
        alert_id::text
      );
    end if;
  end loop;

  return jsonb_build_object('created', created_count);
end;
$$;

-- Automatically resolve open SLA breaches as soon as the missed milestone is completed,
-- while preserving breach history and leaving Admin escalation status independent.
create or replace function public.resolve_order_sla_alerts_on_order_update()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.status::text = new.status::text then
    return new;
  end if;

  update public.order_sla_alerts a
  set status = 'resolved',
      resolved_at = coalesce(a.resolved_at, now())
  where a.order_id = new.id
    and a.status = 'open'
    and public.order_sla_milestone_satisfied(new.status::text, new.fulfilment_mode, a.milestone);

  return new;
end;
$$;

drop trigger if exists resolve_order_sla_alerts_on_order_update on public.orders;
create trigger resolve_order_sla_alerts_on_order_update
  after update of status on public.orders
  for each row execute function public.resolve_order_sla_alerts_on_order_update();

-- Operations -> Admin escalation RPC
create or replace function public.create_order_sla_escalation(
  p_alert_id uuid,
  p_sender_id uuid,
  p_remarks text,
  p_sla_breach_details text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  trimmed_remarks text := trim(coalesce(p_remarks, ''));
  sender_profile public.profiles;
  alert_row public.order_sla_alerts;
  order_row public.orders;
  vendor_name_value text;
  sender_name_value text;
  expected_status_value text;
  breach_details_value text;
  existing_escalation public.order_sla_escalations;
  escalation_id uuid;
  created_at_value timestamptz;
begin
  if char_length(trimmed_remarks) not between 1 and 2000 then
    raise exception 'Escalation remarks must be between 1 and 2000 characters';
  end if;

  select * into sender_profile
  from public.profiles
  where id = p_sender_id and role = 'operations' and coalesce(staff_active, true);
  if not found then
    raise exception 'Operations access required';
  end if;

  select * into alert_row
  from public.order_sla_alerts
  where id = p_alert_id
  for update;
  if not found then
    raise exception 'SLA alert not found';
  end if;
  if alert_row.status <> 'open' then
    raise exception 'Only open SLA alerts can be escalated to Admin';
  end if;

  select * into order_row from public.orders where id = alert_row.order_id;
  if not found then
    raise exception 'Order not found';
  end if;
  select v.name into vendor_name_value from public.vendors v where v.id = alert_row.vendor_id;

  sender_name_value := coalesce(nullif(trim(sender_profile.full_name), ''), 'Operations');
  expected_status_value := case alert_row.milestone
    when 'accept' then 'Confirmed'
    when 'prepare' then 'Preparing'
    when 'ready' then case when order_row.fulfilment_mode = 'vendor_delivery' then 'Ready' else 'Ready For Pickup' end
    when 'dispatch' then case when order_row.fulfilment_mode = 'vendor_delivery' then 'Out For Delivery' else 'Picked Up' end
    else case when order_row.fulfilment_mode = 'vendor_delivery' then 'Delivered' else 'Order Completed' end
  end;
  breach_details_value := coalesce(
    nullif(trim(coalesce(p_sla_breach_details, '')), ''),
    format('%s milestone missed (order status: %s)', expected_status_value, order_row.status::text)
  );

  select * into existing_escalation
  from public.order_sla_escalations
  where alert_id = alert_row.id and status = 'pending_admin_review'
  order by created_at desc
  limit 1
  for update;

  if found then
    escalation_id := existing_escalation.id;
    created_at_value := existing_escalation.created_at;
    update public.order_sla_escalations
    set remarks = trimmed_remarks,
        current_order_status = order_row.status::text,
        expected_order_status = expected_status_value,
        sla_breach_details = breach_details_value,
        updated_at = now()
    where id = escalation_id;
  else
    insert into public.order_sla_escalations (
      alert_id, order_id, vendor_id, vendor_name, order_number,
      current_order_status, expected_order_status, sla_breach_details, sla_deadline_at,
      sender_id, sender_name, remarks, status
    ) values (
      alert_row.id, order_row.id, alert_row.vendor_id, coalesce(vendor_name_value, 'Vendor'), coalesce(order_row.order_number, order_row.id::text),
      order_row.status::text, expected_status_value, breach_details_value, alert_row.deadline_at,
      sender_profile.id, sender_name_value, trimmed_remarks, 'pending_admin_review'
    )
    returning id, created_at into escalation_id, created_at_value;
  end if;

  insert into public.order_sla_escalation_messages (
    escalation_id, alert_id, sender_id, sender_role, sender_name, message
  ) values (
    escalation_id, alert_row.id, sender_profile.id, 'operations', sender_name_value, trimmed_remarks
  );

  insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
  select p.id, 'order_sla_escalation', 'SLA escalation from Operations',
    format('Order %s (%s) escalated by %s: %s', coalesce(order_row.order_number, order_row.id::text), coalesce(vendor_name_value, 'Vendor'), sender_name_value, left(trimmed_remarks, 240)),
    'order_sla_alert', alert_row.id::text
  from public.profiles p
  where p.role = 'admin' and coalesce(p.staff_active, true);

  insert into public.audit_logs (actor_id, actor_role, actor_name, action, entity_type, entity_id, after_data)
  values (
    sender_profile.id,
    'operations',
    sender_name_value,
    'order_sla_escalated',
    'order_sla_escalations',
    escalation_id::text,
    jsonb_build_object(
      'alert_id', alert_row.id,
      'order_id', order_row.id,
      'order_number', order_row.order_number,
      'vendor_name', coalesce(vendor_name_value, 'Vendor'),
      'current_order_status', order_row.status::text,
      'expected_order_status', expected_status_value,
      'sla_deadline_at', alert_row.deadline_at,
      'remarks', trimmed_remarks
    )
  );

  return jsonb_build_object(
    'id', escalation_id,
    'alert_id', alert_row.id,
    'status', 'pending_admin_review',
    'created_at', created_at_value
  );
end;
$$;

-- Admin -> Resolve escalation RPC (independent of SLA breach resolution)
create or replace function public.resolve_order_sla_escalation(
  p_escalation_id uuid,
  p_admin_id uuid,
  p_resolution_note text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  trimmed_note text := nullif(trim(coalesce(p_resolution_note, '')), '');
  admin_profile public.profiles;
  escalation_row public.order_sla_escalations;
  admin_name_value text;
  resolved_at_value timestamptz := now();
begin
  if trimmed_note is not null and char_length(trimmed_note) > 2000 then
    raise exception 'Resolution note cannot exceed 2000 characters';
  end if;

  select * into admin_profile
  from public.profiles
  where id = p_admin_id and role = 'admin' and coalesce(staff_active, true);
  if not found then
    raise exception 'Super Admin access required';
  end if;

  select * into escalation_row
  from public.order_sla_escalations
  where id = p_escalation_id
  for update;
  if not found then
    raise exception 'Escalation not found';
  end if;
  if escalation_row.status = 'resolved' then
    return jsonb_build_object(
      'id', escalation_row.id,
      'alert_id', escalation_row.alert_id,
      'status', 'resolved',
      'resolved_at', escalation_row.resolved_at
    );
  end if;

  admin_name_value := coalesce(nullif(trim(admin_profile.full_name), ''), 'Super Admin');

  update public.order_sla_escalations
  set status = 'resolved',
      resolved_by = admin_profile.id,
      resolved_by_name = admin_name_value,
      resolution_note = trimmed_note,
      resolved_at = resolved_at_value,
      updated_at = resolved_at_value
  where id = escalation_row.id;

  insert into public.order_sla_escalation_messages (
    escalation_id, alert_id, sender_id, sender_role, sender_name, message
  ) values (
    escalation_row.id,
    escalation_row.alert_id,
    admin_profile.id,
    'admin',
    admin_name_value,
    coalesce(trimmed_note, 'Escalation reviewed and resolved by Super Admin.')
  );

  insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
  select p.id, 'order_sla_escalation', 'SLA escalation resolved by Admin',
    format('Admin (%s) resolved the SLA escalation for order %s (%s).%s',
      admin_name_value,
      escalation_row.order_number,
      escalation_row.vendor_name,
      case when trimmed_note is not null then ' Note: ' || left(trimmed_note, 200) else '' end),
    'order_sla_alert', escalation_row.alert_id::text
  from public.profiles p
  where (p.id = escalation_row.sender_id or (p.role = 'operations' and coalesce(p.staff_active, true)));

  insert into public.audit_logs (actor_id, actor_role, actor_name, action, entity_type, entity_id, before_data, after_data)
  values (
    admin_profile.id,
    'admin',
    admin_name_value,
    'order_sla_escalation_resolved',
    'order_sla_escalations',
    escalation_row.id::text,
    jsonb_build_object('status', escalation_row.status),
    jsonb_build_object('status', 'resolved', 'resolution_note', trimmed_note, 'resolved_at', resolved_at_value)
  );

  return jsonb_build_object(
    'id', escalation_row.id,
    'alert_id', escalation_row.alert_id,
    'status', 'resolved',
    'resolved_at', resolved_at_value
  );
end;
$$;

-- Harden Admin -> Vendor SLA follow-up messaging with active-admin check and audit log entry.
create or replace function public.send_order_sla_vendor_message(
  p_alert_id uuid,
  p_sender_id uuid,
  p_message text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  trimmed_message text := trim(coalesce(p_message, ''));
  admin_profile public.profiles;
  alert_row public.order_sla_alerts;
  order_number_value text;
  vendor_owner uuid;
  vendor_name_value text;
  admin_name_value text;
  message_id uuid;
  body_value text;
begin
  if char_length(trimmed_message) not between 1 and 2000 then
    raise exception 'Message must be between 1 and 2000 characters';
  end if;

  select * into admin_profile
  from public.profiles
  where id = p_sender_id and role = 'admin' and coalesce(staff_active, true);
  if not found then
    raise exception 'Admin access required';
  end if;

  select * into alert_row from public.order_sla_alerts where id = p_alert_id;
  if not found then raise exception 'SLA alert not found'; end if;
  select o.order_number into order_number_value from public.orders o where o.id = alert_row.order_id;
  select v.owner_id, v.name into vendor_owner, vendor_name_value from public.vendors v where v.id = alert_row.vendor_id;
  if vendor_owner is null then raise exception 'This vendor does not have an account for in-app messaging'; end if;

  insert into public.order_sla_vendor_messages (alert_id, order_id, vendor_id, sender_id, message)
  values (alert_row.id, alert_row.order_id, alert_row.vendor_id, p_sender_id, trimmed_message)
  returning id into message_id;

  body_value := format('Admin follow-up for order %s: %s', coalesce(order_number_value, alert_row.order_id::text), trimmed_message);
  insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
  values (vendor_owner, 'order_sla_message', 'Message from Sheplates Admin', body_value, 'order_sla_alert', alert_row.id::text);

  admin_name_value := coalesce(nullif(trim(admin_profile.full_name), ''), 'Super Admin');
  insert into public.audit_logs (actor_id, actor_role, actor_name, action, entity_type, entity_id, after_data)
  values (
    admin_profile.id,
    'admin',
    admin_name_value,
    'order_sla_vendor_messaged',
    'order_sla_vendor_messages',
    message_id::text,
    jsonb_build_object(
      'alert_id', alert_row.id,
      'order_id', alert_row.order_id,
      'order_number', coalesce(order_number_value, alert_row.order_id::text),
      'vendor_id', alert_row.vendor_id,
      'vendor_name', coalesce(vendor_name_value, 'Vendor'),
      'message', trimmed_message
    )
  );

  return jsonb_build_object('id', message_id);
end;
$$;

revoke all on function public.raise_order_sla_alerts(jsonb) from public, anon, authenticated;
revoke all on function public.create_order_sla_escalation(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.resolve_order_sla_escalation(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.send_order_sla_vendor_message(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.raise_order_sla_alerts(jsonb) to service_role;
grant execute on function public.create_order_sla_escalation(uuid, uuid, text, text) to service_role;
grant execute on function public.resolve_order_sla_escalation(uuid, uuid, text) to service_role;
grant execute on function public.send_order_sla_vendor_message(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
