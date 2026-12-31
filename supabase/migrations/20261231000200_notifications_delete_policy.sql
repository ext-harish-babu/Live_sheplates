-- Allow authenticated users (customers, vendors, operations, admin) to delete
-- only their own notifications so removed / cleared notifications stay gone after refresh.

drop policy if exists notifications_delete_self on public.notifications;
create policy notifications_delete_self
  on public.notifications
  for delete
  using (recipient_id = auth.uid());
