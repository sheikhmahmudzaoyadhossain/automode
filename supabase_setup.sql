-- AutoMode Control Panel — Idempotent Supabase Setup
-- Safe to run multiple times without touching existing dekhbi-naki tables.

create extension if not exists "pgcrypto";

-- 1. automation_sources
create table if not exists public.automation_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  url text not null unique,
  source_type text not null default 'blogger' check (source_type in ('blogger', 'generic')),
  auto_scan boolean not null default true,
  scan_interval_minutes integer not null default 30,
  last_checked_at timestamptz,
  new_videos_found integer not null default 0,
  status text not null default 'active' check (status in ('active', 'paused', 'scanning', 'error')),
  created_at timestamptz not null default now()
);

-- 2. automation_queue
create table if not exists public.automation_queue (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.automation_sources(id) on delete set null,
  source_post_url text not null unique,
  title text not null,
  thumbnail_url text not null,
  video_parts jsonb not null default '[]'::jsonb,
  destination_video_id uuid,
  destination_url text,
  upload_status text not null default 'pending' check (upload_status in ('pending', 'uploaded', 'failed')),
  telegram_status text not null default 'pending' check (telegram_status in ('pending', 'posted', 'failed')),
  telegram_message_id text,
  facebook_status text not null default 'pending' check (facebook_status in ('pending', 'disabled')),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. automation_settings (single-row config id = 1)
create table if not exists public.automation_settings (
  id integer primary key default 1 check (id = 1),
  master_auto_mode boolean not null default true,
  auto_upload boolean not null default true,
  auto_telegram boolean not null default true,
  auto_facebook boolean not null default false,
  skip_duplicates boolean not null default true,
  scan_interval_minutes integer not null default 30,
  telegram_bot_token text not null default '',
  telegram_chat_id text not null default '@dekhbinaki',
  telegram_delay_seconds numeric not null default 3.5,
  updated_at timestamptz not null default now()
);

insert into public.automation_settings (
  id,
  master_auto_mode,
  auto_upload,
  auto_telegram,
  auto_facebook,
  skip_duplicates,
  scan_interval_minutes,
  telegram_bot_token,
  telegram_chat_id,
  telegram_delay_seconds
)
values (
  1,
  true,
  true,
  true,
  false,
  true,
  30,
  '',
  '@dekhbinaki',
  3.5
)
on conflict (id) do nothing;

-- 4. automation_logs
create table if not exists public.automation_logs (
  id uuid primary key default gen_random_uuid(),
  stage text not null check (stage in ('SCRAPER', 'UPLOADER', 'LINK', 'TELEGRAM', 'SCHEDULER')),
  level text not null default 'info' check (level in ('info', 'success', 'warn', 'error')),
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_automation_queue_created_at on public.automation_queue(created_at desc);
create index if not exists idx_automation_logs_created_at on public.automation_logs(created_at desc);

-- Row Level Security (Admin authenticated users can manage; service_role bypasses RLS)
alter table public.automation_sources enable row level security;
alter table public.automation_queue enable row level security;
alter table public.automation_settings enable row level security;
alter table public.automation_logs enable row level security;

drop policy if exists "Authenticated full access sources" on public.automation_sources;
create policy "Authenticated full access sources"
  on public.automation_sources for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "Authenticated full access queue" on public.automation_queue;
create policy "Authenticated full access queue"
  on public.automation_queue for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "Authenticated full access settings" on public.automation_settings;
create policy "Authenticated full access settings"
  on public.automation_settings for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "Authenticated full access logs" on public.automation_logs;
create policy "Authenticated full access logs"
  on public.automation_logs for all
  to authenticated
  using (true)
  with check (true);

-- Seed default source (unicsociety1.blogspot.com)
insert into public.automation_sources (name, url, source_type, auto_scan, scan_interval_minutes, status)
values ('Unic Society', 'https://unicsociety1.blogspot.com/', 'blogger', true, 30, 'active')
on conflict (url) do nothing;
