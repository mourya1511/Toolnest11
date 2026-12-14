create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null,
  timezone text not null default 'Asia/Kolkata',
  currency text not null default 'INR',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.employment_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  company_name text not null default '',
  monthly_salary numeric(12,2) not null default 0 check (monthly_salary >= 0),
  monthly_working_days numeric(5,2) not null default 26 check (monthly_working_days > 0),
  daily_working_hours numeric(5,2) not null default 9 check (daily_working_hours > 0),
  overtime_multiplier numeric(5,2) not null default 1 check (overtime_multiplier >= 0),
  currency text not null default 'INR',
  paid_leave_entitlement numeric(5,2) not null default 0 check (paid_leave_entitlement >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.overtime_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  work_date date not null,
  start_time time,
  end_time time,
  overtime_hours numeric(7,2) not null check (overtime_hours >= 0 and overtime_hours <= 24),
  overtime_amount numeric(12,2) not null default 0,
  description text not null default '',
  status text not null default 'saved' check (status in ('saved','approved','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists overtime_entries_user_date_idx on public.overtime_entries(user_id, work_date desc);

create table if not exists public.leave_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  leave_type text not null,
  start_date date not null,
  end_date date not null,
  total_days numeric(5,2) not null check (total_days > 0),
  paid_or_unpaid text not null check (paid_or_unpaid in ('paid','unpaid')),
  reason text not null default '',
  status text not null default 'requested' check (status in ('requested','approved','rejected','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index if not exists leave_entries_user_dates_idx on public.leave_entries(user_id, start_date desc);

create table if not exists public.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_identifier text not null,
  device_name text not null default '',
  browser_name text not null default '',
  operating_system text not null default '',
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_login_at timestamptz not null default now(),
  unique(user_id, device_identifier)
);

create table if not exists public.notification_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  email_notifications boolean not null default true,
  new_device_alerts boolean not null default true,
  login_alerts boolean not null default false,
  ot_notifications boolean not null default true,
  leave_notifications boolean not null default true,
  profile_notifications boolean not null default true,
  sms_notifications boolean not null default false,
  phone_number text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null,
  delivery_channel text not null check (delivery_channel in ('email','sms')),
  delivery_status text not null check (delivery_status in ('queued','sent','failed')),
  provider_message_id text,
  error_message text,
  created_at timestamptz not null default now()
);

create table if not exists public.activity_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null,
  description text not null,
  record_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists activity_history_user_created_idx on public.activity_history(user_id, created_at desc);

alter table public.profiles enable row level security;
alter table public.employment_settings enable row level security;
alter table public.overtime_entries enable row level security;
alter table public.leave_entries enable row level security;
alter table public.user_devices enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.notification_logs enable row level security;
alter table public.activity_history enable row level security;

create policy "profiles own access" on public.profiles for all to authenticated
using (id = auth.uid()) with check (id = auth.uid());
create policy "employment own access" on public.employment_settings for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "ot own access" on public.overtime_entries for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "leave own access" on public.leave_entries for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "devices own access" on public.user_devices for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "preferences own access" on public.notification_preferences for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "notification logs own read" on public.notification_logs for select to authenticated
using (user_id = auth.uid());
create policy "activity own read" on public.activity_history for select to authenticated
using (user_id = auth.uid());
create policy "activity own insert" on public.activity_history for insert to authenticated
with check (user_id = auth.uid());

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id,email,full_name)
  values (new.id, coalesce(new.email,''), coalesce(new.raw_user_meta_data->>'full_name',''))
  on conflict (id) do update set email=excluded.email, full_name=coalesce(nullif(profiles.full_name,''),excluded.full_name);
  insert into public.employment_settings(user_id) values (new.id) on conflict (user_id) do nothing;
  insert into public.notification_preferences(user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.handle_user_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.profiles
  set email=coalesce(new.email,''),
      full_name=coalesce(nullif(new.raw_user_meta_data->>'full_name',''),profiles.full_name),
      updated_at=now()
  where id=new.id;
  return new;
end;
$$;
drop trigger if exists on_auth_user_updated on auth.users;
create trigger on_auth_user_updated
after update on auth.users
for each row execute function public.handle_user_update();

insert into public.profiles(id,email,full_name)
select u.id,coalesce(u.email,''),coalesce(u.raw_user_meta_data->>'full_name','')
from auth.users u
on conflict (id) do update set email=excluded.email;

insert into public.employment_settings(user_id)
select u.id from auth.users u
on conflict (user_id) do nothing;

insert into public.notification_preferences(user_id)
select u.id from auth.users u
on conflict (user_id) do nothing;

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname='profiles_updated_at') then
    create trigger profiles_updated_at before update on public.profiles for each row execute function public.set_updated_at();
  end;
  if not exists (select 1 from pg_trigger where tgname='employment_updated_at') then
    create trigger employment_updated_at before update on public.employment_settings for each row execute function public.set_updated_at();
  end;
  if not exists (select 1 from pg_trigger where tgname='ot_updated_at') then
    create trigger ot_updated_at before update on public.overtime_entries for each row execute function public.set_updated_at();
  end;
  if not exists (select 1 from pg_trigger where tgname='leave_updated_at') then
    create trigger leave_updated_at before update on public.leave_entries for each row execute function public.set_updated_at();
  end;
end $$;
