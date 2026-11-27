-- Record of alerts already emailed (so each alert is sent once).
create table alert_notifications (
  key      text primary key,
  sent_at  timestamptz not null default now()
);
alter table alert_notifications enable row level security;
create policy alert_notifications_admin_read on alert_notifications for select to authenticated using (is_admin());
