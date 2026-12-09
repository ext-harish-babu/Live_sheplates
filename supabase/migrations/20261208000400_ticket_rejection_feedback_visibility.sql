alter table public.support_ticket_review_feedback enable row level security;

drop policy if exists ticket_review_feedback_staff_read on public.support_ticket_review_feedback;
drop policy if exists ticket_review_feedback_parties_read on public.support_ticket_review_feedback;
create policy ticket_review_feedback_parties_read on public.support_ticket_review_feedback
  for select to authenticated
  using (
    exists (
      select 1
      from public.support_tickets t
      where t.id = support_ticket_review_feedback.ticket_id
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

revoke all on public.support_ticket_review_feedback from public, anon, authenticated;
grant select on public.support_ticket_review_feedback to authenticated;

notify pgrst, 'reload schema';
