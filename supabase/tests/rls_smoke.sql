-- Replace both UUID placeholders with two different disposable auth.users IDs.
-- Run the whole script in the Supabase SQL Editor as a database administrator.
-- All seed rows are inside a transaction and are removed by the final ROLLBACK.

begin;

insert into public.profiles (id, email, full_name)
values ('REPLACE_WITH_OWNER_A_UUID', 'rls-smoke@example.invalid', 'RLS smoke test')
on conflict (id) do nothing;

insert into public.employment_settings (user_id)
values ('REPLACE_WITH_OWNER_A_UUID')
on conflict (user_id) do nothing;

insert into public.notification_preferences (user_id)
values ('REPLACE_WITH_OWNER_A_UUID')
on conflict (user_id) do nothing;

insert into public.overtime_entries (user_id, work_date, overtime_hours, description)
values ('REPLACE_WITH_OWNER_A_UUID', current_date, 1, 'toolnest-rls-smoke');

insert into public.leave_entries (
  user_id, leave_type, start_date, end_date, total_days, paid_or_unpaid, reason
)
values (
  'REPLACE_WITH_OWNER_A_UUID',
  'RLS smoke test',
  current_date,
  current_date,
  1,
  'unpaid',
  'toolnest-rls-smoke'
);

insert into public.user_devices (user_id, device_identifier)
values ('REPLACE_WITH_OWNER_A_UUID', 'toolnest-rls-smoke');

insert into public.notification_logs (
  user_id, event_type, delivery_channel, delivery_status
)
values (
  'REPLACE_WITH_OWNER_A_UUID',
  'toolnest-rls-smoke',
  'email',
  'queued'
);

insert into public.activity_history (user_id, event_type, description)
values ('REPLACE_WITH_OWNER_A_UUID', 'toolnest-rls-smoke', 'toolnest-rls-smoke');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'REPLACE_WITH_OWNER_B_UUID', true);

do $$
declare
  affected_rows integer;
begin
  if exists (select 1 from public.profiles where id = 'REPLACE_WITH_OWNER_A_UUID') then
    raise exception 'RLS leak: profiles';
  end if;
  if exists (select 1 from public.employment_settings where user_id = 'REPLACE_WITH_OWNER_A_UUID') then
    raise exception 'RLS leak: employment_settings';
  end if;
  if exists (select 1 from public.overtime_entries where description = 'toolnest-rls-smoke') then
    raise exception 'RLS leak: overtime_entries';
  end if;
  if exists (select 1 from public.leave_entries where reason = 'toolnest-rls-smoke') then
    raise exception 'RLS leak: leave_entries';
  end if;
  if exists (select 1 from public.user_devices where device_identifier = 'toolnest-rls-smoke') then
    raise exception 'RLS leak: user_devices';
  end if;
  if exists (select 1 from public.notification_preferences where user_id = 'REPLACE_WITH_OWNER_A_UUID') then
    raise exception 'RLS leak: notification_preferences';
  end if;
  if exists (select 1 from public.notification_logs where event_type = 'toolnest-rls-smoke') then
    raise exception 'RLS leak: notification_logs';
  end if;
  if exists (select 1 from public.activity_history where event_type = 'toolnest-rls-smoke') then
    raise exception 'RLS leak: activity_history';
  end if;

  update public.overtime_entries
  set description = 'toolnest-rls-smoke-forbidden-update'
  where description = 'toolnest-rls-smoke';
  get diagnostics affected_rows = row_count;
  if affected_rows <> 0 then
    raise exception 'RLS failure: cross-user update was accepted';
  end if;

  delete from public.overtime_entries where description = 'toolnest-rls-smoke';
  get diagnostics affected_rows = row_count;
  if affected_rows <> 0 then
    raise exception 'RLS failure: cross-user delete was accepted';
  end if;

  begin
    insert into public.overtime_entries (user_id, work_date, overtime_hours, description)
    values ('REPLACE_WITH_OWNER_A_UUID', current_date, 1, 'toolnest-rls-smoke-forbidden');
    raise exception 'RLS failure: cross-user insert was accepted';
  exception
    when insufficient_privilege then null;
  end;
end
$$;

select set_config('request.jwt.claim.sub', 'REPLACE_WITH_OWNER_A_UUID', true);

do $$
begin
  if not exists (select 1 from public.profiles where id = 'REPLACE_WITH_OWNER_A_UUID') then
    raise exception 'RLS denied owner access: profiles';
  end if;
  if not exists (select 1 from public.employment_settings where user_id = 'REPLACE_WITH_OWNER_A_UUID') then
    raise exception 'RLS denied owner access: employment_settings';
  end if;
  if not exists (select 1 from public.overtime_entries where description = 'toolnest-rls-smoke') then
    raise exception 'RLS denied owner access: overtime_entries';
  end if;
  if not exists (select 1 from public.leave_entries where reason = 'toolnest-rls-smoke') then
    raise exception 'RLS denied owner access: leave_entries';
  end if;
  if not exists (select 1 from public.user_devices where device_identifier = 'toolnest-rls-smoke') then
    raise exception 'RLS denied owner access: user_devices';
  end if;
  if not exists (select 1 from public.notification_preferences where user_id = 'REPLACE_WITH_OWNER_A_UUID') then
    raise exception 'RLS denied owner access: notification_preferences';
  end if;
  if not exists (select 1 from public.notification_logs where event_type = 'toolnest-rls-smoke') then
    raise exception 'RLS denied owner access: notification_logs';
  end if;
  if not exists (select 1 from public.activity_history where event_type = 'toolnest-rls-smoke') then
    raise exception 'RLS denied owner access: activity_history';
  end if;
end
$$;

reset role;
rollback;
