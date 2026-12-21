begin;

lock table public.support_tickets in access exclusive mode;

drop trigger if exists support_tickets_generate_ticket_number on public.support_tickets;
drop trigger if exists support_tickets_ticket_number_immutable on public.support_tickets;

alter table public.support_tickets
  alter column ticket_number drop default;

create or replace function public.generate_support_ticket_number()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_prefix text;
  v_candidate text;
  v_suffix integer := 0;
  v_instant timestamptz := clock_timestamp();
begin
  if tg_op = 'UPDATE' then
    if new.ticket_number is distinct from old.ticket_number then
      raise exception 'Support ticket numbers are immutable';
    end if;
    return new;
  end if;

  v_prefix := 'TKT-' || to_char(v_instant at time zone 'Asia/Kolkata', 'DD_MM_YYYY_HH24_MI_SS');
  v_candidate := v_prefix;

  perform pg_advisory_xact_lock(hashtext(v_prefix)::bigint);

  while exists (
    select 1
    from public.support_tickets
    where ticket_number = v_candidate
  ) loop
    v_suffix := v_suffix + 1;
    v_candidate := v_prefix || '_' || lpad(v_suffix::text, 2, '0');
  end loop;

  new.ticket_number := v_candidate;
  return new;
end;
$$;

with numbered as (
  select
    id,
    to_char(created_at at time zone 'Asia/Kolkata', 'DD_MM_YYYY_HH24_MI_SS') as stamp,
    row_number() over (
      partition by to_char(created_at at time zone 'Asia/Kolkata', 'DD_MM_YYYY_HH24_MI_SS')
      order by created_at, id
    ) as sequence_number
  from public.support_tickets
)
update public.support_tickets as ticket
set ticket_number = 'TKT-' || numbered.stamp ||
  case
    when numbered.sequence_number = 1 then ''
    else '_' || lpad((numbered.sequence_number - 1)::text, 2, '0')
  end
from numbered
where ticket.id = numbered.id;

create trigger support_tickets_generate_ticket_number
before insert on public.support_tickets
for each row
execute function public.generate_support_ticket_number();

create trigger support_tickets_ticket_number_immutable
before update of ticket_number on public.support_tickets
for each row
execute function public.generate_support_ticket_number();

commit;
