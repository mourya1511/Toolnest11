-- Keep this migration safe to re-apply: it changes policies/triggers only and
-- never rewrites or removes application rows.

do $$
declare
  table_name text;
  owner_column text;
begin
  for table_name, owner_column in
    select * from (values
      ('profiles', 'id'),
      ('employment_settings', 'user_id'),
      ('overtime_entries', 'user_id'),
      ('leave_entries', 'user_id'),
      ('user_devices', 'user_id'),
      ('notification_preferences', 'user_id'),
      ('notification_logs', 'user_id'),
      ('activity_history', 'user_id')
    ) as owned_tables(table_name, owner_column)
  loop
    execute format('alter table public.%I enable row level security', table_name);

    if not exists (
      select 1
      from pg_catalog.pg_policies
      where schemaname = 'public'
        and tablename = table_name
        and policyname = 'toolnest_owner_guard'
    ) then
      execute format(
        'create policy toolnest_owner_guard on public.%I as restrictive for all to public using (%I = (select auth.uid())) with check (%I = (select auth.uid()))',
        table_name,
        owner_column,
        owner_column
      );
    end if;
  end loop;
end
$$;

grant select, insert, update, delete on
  public.profiles,
  public.employment_settings,
  public.overtime_entries,
  public.leave_entries,
  public.user_devices,
  public.notification_preferences,
  public.notification_logs,
  public.activity_history
to authenticated;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_updated_at on public.profiles;
create trigger profiles_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists employment_updated_at on public.employment_settings;
create trigger employment_updated_at
before update on public.employment_settings
for each row execute function public.set_updated_at();

drop trigger if exists ot_updated_at on public.overtime_entries;
create trigger ot_updated_at
before update on public.overtime_entries
for each row execute function public.set_updated_at();

drop trigger if exists leave_updated_at on public.leave_entries;
create trigger leave_updated_at
before update on public.leave_entries
for each row execute function public.set_updated_at();

drop trigger if exists notification_preferences_updated_at on public.notification_preferences;
create trigger notification_preferences_updated_at
before update on public.notification_preferences
for each row execute function public.set_updated_at();

create or replace function public.log_toolnest_deleted_record()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  event_type text;
  description text;
begin
  -- Do not write activity rows during auth.users cascades.
  if pg_trigger_depth() > 1 then
    return old;
  end if;

  if tg_table_name = 'overtime_entries' then
    event_type := 'ot_deleted';
    description := format('Overtime deleted for %s: %s hours.', old.work_date, old.overtime_hours);
  elsif tg_table_name = 'leave_entries' then
    event_type := 'leave_deleted';
    description := format('Leave deleted: %s (%s to %s).', old.leave_type, old.start_date, old.end_date);
  else
    event_type := 'device_removed';
    description := format('Registered device removed: %s.', old.device_name);
  end if;

  insert into public.activity_history (user_id, event_type, description, record_id)
  values (old.user_id, event_type, description, old.id);

  return old;
end;
$$;

drop trigger if exists overtime_entry_deleted on public.overtime_entries;
create trigger overtime_entry_deleted
after delete on public.overtime_entries
for each row execute function public.log_toolnest_deleted_record();

drop trigger if exists leave_entry_deleted on public.leave_entries;
create trigger leave_entry_deleted
after delete on public.leave_entries
for each row execute function public.log_toolnest_deleted_record();

drop trigger if exists user_device_deleted on public.user_devices;
create trigger user_device_deleted
after delete on public.user_devices
for each row execute function public.log_toolnest_deleted_record();

do $$
declare
  table_name text;
begin
  if exists (
    select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime'
  ) then
    for table_name in
      select unnest(array[
        'profiles',
        'employment_settings',
        'overtime_entries',
        'leave_entries',
        'user_devices',
        'notification_preferences',
        'activity_history'
      ])
    loop
      if not exists (
        select 1
        from pg_catalog.pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = table_name
      ) then
        execute format('alter publication supabase_realtime add table public.%I', table_name);
      end if;
    end loop;
  end if;
end
$$;
