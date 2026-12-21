alter type public.order_status add value if not exists 'order_completed';

create or replace function public.accept_third_party_delivery(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  request_row public.third_party_delivery_requests;
  vendor_for_user uuid;
begin
  if auth.uid() is null or public.current_app_role() <> 'vendor' then
    return jsonb_build_object('ok', false, 'error', 'unauthorized');
  end if;
  select vendor_id into vendor_for_user from public.profiles where id = auth.uid();
  select r.* into request_row
  from public.third_party_delivery_requests r
  join public.orders o on o.id = r.order_id
  where r.order_id = p_order_id and r.vendor_id = vendor_for_user
    and o.vendor_id = vendor_for_user and o.fulfilment_mode = 'third_party_delivery'
  for update of r;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if request_row.status = 'accepted' then
    update public.orders set status = 'confirmed', updated_at = now()
    where id = p_order_id and status = 'awarded';
    return jsonb_build_object('ok', true, 'order_id', p_order_id, 'status', 'accepted');
  end if;
  if request_row.status <> 'pending' then
    return jsonb_build_object('ok', false, 'error', 'not_pending');
  end if;
  if not exists (
    select 1 from public.payments p
    where p.order_id = p_order_id and lower(p.status) in ('paid', 'captured', 'success', 'succeeded')
  ) then return jsonb_build_object('ok', false, 'error', 'payment_required'); end if;
  update public.third_party_delivery_requests
  set status = 'accepted', accepted_at = now(), updated_at = now()
  where order_id = p_order_id;
  update public.orders set status = 'confirmed', updated_at = now()
  where id = p_order_id and status = 'awarded';
  return jsonb_build_object('ok', true, 'order_id', p_order_id, 'status', 'accepted');
end;
$$;

create table if not exists public.order_sla_alerts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  milestone text not null check (milestone in ('accept', 'prepare', 'ready', 'dispatch', 'complete')),
  deadline_at timestamptz not null,
  current_status text not null,
  status text not null default 'open' check (status in ('open', 'resolved', 'superseded')),
  breached_at timestamptz not null default now(),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (order_id, milestone, deadline_at)
);

create index if not exists order_sla_alerts_status_breached_idx
  on public.order_sla_alerts (status, breached_at desc);
create index if not exists order_sla_alerts_vendor_idx
  on public.order_sla_alerts (vendor_id, breached_at desc);

create table if not exists public.order_sla_vendor_messages (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.order_sla_alerts(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  sender_id uuid not null references public.profiles(id),
  message text not null check (char_length(trim(message)) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index if not exists order_sla_vendor_messages_alert_idx
  on public.order_sla_vendor_messages (alert_id, created_at);

alter table public.order_sla_alerts enable row level security;
alter table public.order_sla_vendor_messages enable row level security;
revoke all on public.order_sla_alerts, public.order_sla_vendor_messages from public, anon, authenticated;
grant select on public.order_sla_alerts, public.order_sla_vendor_messages to authenticated;
grant all on public.order_sla_alerts, public.order_sla_vendor_messages to service_role;

drop policy if exists order_sla_alerts_party_read on public.order_sla_alerts;
create policy order_sla_alerts_party_read on public.order_sla_alerts
  for select using (
    public.current_app_role() in ('operations', 'admin')
    or public.owns_vendor(vendor_id)
  );

drop policy if exists order_sla_messages_party_read on public.order_sla_vendor_messages;
create policy order_sla_messages_party_read on public.order_sla_vendor_messages
  for select using (
    public.current_app_role() in ('operations', 'admin')
    or public.owns_vendor(vendor_id)
  );

create or replace function public.order_sla_milestone_satisfied(
  p_status text,
  p_fulfilment_mode text,
  p_milestone text
) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select case
    when lower(coalesce(p_status, '')) in ('cancelled', 'expired') then true
    when p_milestone = 'accept' then lower(coalesce(p_status, '')) not in ('awarded', 'awaiting_payment')
    when p_milestone = 'prepare' then lower(coalesce(p_status, '')) in ('preparing', 'ready', 'ready_for_pickup', 'out_for_delivery', 'delivered', 'completed', 'order_completed')
    when p_milestone = 'ready' then lower(coalesce(p_status, '')) in ('ready', 'ready_for_pickup', 'out_for_delivery', 'delivered', 'completed', 'order_completed')
    when p_milestone = 'dispatch' and p_fulfilment_mode = 'vendor_delivery'
      then lower(coalesce(p_status, '')) in ('out_for_delivery', 'delivered', 'completed', 'order_completed')
    when p_milestone = 'dispatch'
      then lower(coalesce(p_status, '')) in ('delivered', 'completed', 'order_completed', 'picked_up_by_user', 'picked_up_by_third_party_for_user')
    when p_milestone = 'complete'
      then lower(coalesce(p_status, '')) in ('delivered', 'completed', 'order_completed')
    else false
  end;
$$;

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
  recipient record;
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
    if not found or public.order_sla_milestone_satisfied(order_row.status::text, order_row.fulfilment_mode, milestone_value) then
      continue;
    end if;

    insert into public.order_sla_alerts (
      order_id, vendor_id, milestone, deadline_at, current_status
    ) values (
      order_row.id, order_row.vendor_id, milestone_value, deadline_value, order_row.status::text
    )
    on conflict (order_id, milestone, deadline_at) do nothing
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

create or replace function public.send_order_sla_vendor_message(
  p_alert_id uuid,
  p_sender_id uuid,
  p_message text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  alert_row public.order_sla_alerts;
  order_number_value text;
  vendor_owner uuid;
  message_id uuid;
  body_value text;
begin
  if char_length(trim(coalesce(p_message, ''))) not between 1 and 2000 then
    raise exception 'Message must be between 1 and 2000 characters';
  end if;
  if not exists (select 1 from public.profiles where id = p_sender_id and role = 'admin') then
    raise exception 'Admin access required';
  end if;

  select * into alert_row from public.order_sla_alerts where id = p_alert_id;
  if not found then raise exception 'SLA alert not found'; end if;
  select o.order_number into order_number_value from public.orders o where o.id = alert_row.order_id;
  select v.owner_id into vendor_owner from public.vendors v where v.id = alert_row.vendor_id;
  if vendor_owner is null then raise exception 'This vendor does not have an account for in-app messaging'; end if;

  insert into public.order_sla_vendor_messages (alert_id, order_id, vendor_id, sender_id, message)
  values (alert_row.id, alert_row.order_id, alert_row.vendor_id, p_sender_id, trim(p_message))
  returning id into message_id;

  body_value := format('Admin follow-up for order %s: %s', coalesce(order_number_value, alert_row.order_id::text), trim(p_message));
  insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
  values (vendor_owner, 'order_sla_message', 'Message from Sheplates Admin', body_value, 'order_sla_alert', alert_row.id::text);

  return jsonb_build_object('id', message_id);
end;
$$;

revoke all on function public.raise_order_sla_alerts(jsonb) from public, anon, authenticated;
revoke all on function public.send_order_sla_vendor_message(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.raise_order_sla_alerts(jsonb) to service_role;
grant execute on function public.send_order_sla_vendor_message(uuid, uuid, text) to service_role;

alter table public.delivery_tracking_events
  drop constraint if exists delivery_tracking_events_status_check;
alter table public.delivery_tracking_events
  add constraint delivery_tracking_events_status_check
  check (status in ('preparing', 'ready', 'out_for_delivery', 'arriving', 'delivered', 'picked_up_by_user', 'picked_up_by_third_party_for_user', 'order_completed'));

create or replace function public.guard_third_party_delivery_completion()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status::text = 'completed' and new.fulfilment_mode = 'third_party_delivery' then
    raise exception 'Third-party orders must be verified before completion';
  end if;
  if new.status::text = 'completed' and new.fulfilment_mode = 'self_pickup'
     and new.verified_at is null and not new.completed_via_override
     and not exists (select 1 from public.payments p where p.order_id = old.id and p.provider = 'food_drop_pickup') then
    raise exception 'Pickup must be verified before an order is completed';
  end if;

  if new.status::text = 'delivered' then
    if new.fulfilment_mode = 'vendor_delivery' then
      if new.verified_at is null and not new.completed_via_override then
        raise exception 'Vendor delivery must be verified before an order is delivered';
      end if;
    elsif new.fulfilment_mode = 'third_party_delivery' then
      if not exists (
        select 1 from public.third_party_delivery_requests r
        where r.order_id = old.id and r.status = 'delivered' and r.delivered_at is not null
      ) then
        raise exception 'Third-party delivery must be verified before an order is completed';
      end if;
    else
      raise exception 'Pickup orders cannot use the delivered status';
    end if;
  end if;

  if new.status::text = 'order_completed' then
    if new.fulfilment_mode = 'self_pickup' then
      if new.verified_at is null and not new.completed_via_override
         and not exists (select 1 from public.payments p where p.order_id = old.id and p.provider = 'food_drop_pickup') then
        raise exception 'Pickup must be verified before an order is completed';
      end if;
    elsif new.fulfilment_mode = 'third_party_delivery' then
      if not exists (
        select 1 from public.third_party_delivery_requests r
        where r.order_id = old.id and r.status = 'delivered' and r.delivered_at is not null
      ) then
        raise exception 'Third-party pickup must be verified before an order is completed';
      end if;
    else
      raise exception 'Vendor delivery orders must use the delivered status';
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.normalize_order_completion_status()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status::text = 'completed' and new.fulfilment_mode = 'self_pickup' then
    new.status := 'order_completed';
  elsif new.status::text = 'delivered' and new.fulfilment_mode = 'third_party_delivery' then
    new.status := 'order_completed';
  end if;
  return new;
end;
$$;

drop trigger if exists zz_normalize_order_completion_status on public.orders;
create trigger zz_normalize_order_completion_status
  before update of status on public.orders
  for each row execute function public.normalize_order_completion_status();

create or replace function public.record_order_completion_events()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor_id uuid;
begin
  if old.status::text = new.status::text then
    return new;
  end if;

  select v.owner_id into actor_id from public.vendors v where v.id = new.vendor_id;
  actor_id := coalesce(auth.uid(), actor_id, new.customer_id);

  if new.status::text = 'order_completed' then
    if new.fulfilment_mode = 'self_pickup' then
      insert into public.delivery_tracking_events (order_id, vendor_id, status, note, recorded_by)
      values (new.id, new.vendor_id, 'picked_up_by_user', 'Pickup verified.', actor_id);
      insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
      select v.owner_id, 'order', 'Order picked up by user',
        format('Order %s was picked up by the customer. Final status: Order Completed.', new.order_number),
        'order', new.id::text
      from public.vendors v where v.id = new.vendor_id and v.owner_id is not null;
    elsif new.fulfilment_mode = 'third_party_delivery' then
      insert into public.delivery_tracking_events (order_id, vendor_id, status, note, recorded_by)
      values (new.id, new.vendor_id, 'picked_up_by_third_party_for_user', 'Third-party handover verified.', actor_id);
      insert into public.notifications (recipient_id, kind, title, body, entity_type, entity_id)
      select recipient_id, 'order', 'Order picked up by third party',
        format('Order %s was picked up by a third party for the customer. Final status: Order Completed.', new.order_number),
        'order', new.id::text
      from (
        select new.customer_id as recipient_id
        union
        select v.owner_id from public.vendors v where v.id = new.vendor_id and v.owner_id is not null
      ) recipients;
    end if;
    insert into public.delivery_tracking_events (order_id, vendor_id, status, note, recorded_by)
    values (new.id, new.vendor_id, 'order_completed', 'Final order status: Order Completed.', actor_id);
  elsif new.status::text = 'delivered' and new.fulfilment_mode = 'vendor_delivery' then
    insert into public.delivery_tracking_events (order_id, vendor_id, status, note, recorded_by)
    values (new.id, new.vendor_id, 'delivered', 'Delivery verified.', actor_id);
  end if;
  return new;
end;
$$;

drop trigger if exists record_order_completion_events on public.orders;
create trigger record_order_completion_events
  after update of status on public.orders
  for each row execute function public.record_order_completion_events();

notify pgrst, 'reload schema';
