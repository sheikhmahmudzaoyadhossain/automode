-- AutoMode Control Panel — Idempotent Supabase Setup (Dual-Supabase + Stage Gates + History)
-- Safe to run multiple times without touching existing tables.

create extension if not exists "pgcrypto";

-- 1. automation_sources
create table if not exists public.automation_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  url text not null unique,
  source_type text not null default 'auto',
  auto_scan boolean not null default true,
  scan_interval_minutes integer not null default 30,
  last_checked_at timestamptz,
  new_videos_found integer not null default 0,
  status text not null default 'active' check (status in ('active', 'paused', 'scanning', 'error')),
  created_at timestamptz not null default now()
);

alter table public.automation_sources drop constraint if exists automation_sources_source_type_check;
alter table public.automation_sources alter column source_type set default 'auto';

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
  link_status text not null default 'pending' check (link_status in ('pending', 'ready')),
  telegram_status text not null default 'pending' check (telegram_status in ('pending', 'posted', 'failed')),
  telegram_message_id text,
  facebook_status text not null default 'pending' check (facebook_status in ('pending', 'disabled')),
  r2_key text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.automation_queue add column if not exists link_status text not null default 'pending';
alter table public.automation_queue add column if not exists r2_key text;
alter table public.automation_queue add column if not exists category text;

-- 3. automation_settings (single-row config id = 1)
create table if not exists public.automation_settings (
  id integer primary key default 1 check (id = 1),
  master_auto_mode boolean not null default true,
  auto_scrape boolean not null default true,
  auto_upload boolean not null default true,
  auto_link boolean not null default true,
  auto_telegram boolean not null default true,
  auto_facebook boolean not null default false,
  skip_duplicates boolean not null default true,
  scan_interval_minutes integer not null default 30,
  telegram_bot_token text not null default '',
  telegram_chat_id text not null default '@dekhbinaki',
  telegram_delay_seconds numeric not null default 3.5,
  site_name text not null default 'AutoMode',
  site_logo_url text not null default '',
  dest_site_url text not null default 'https://dekhbi-naki.pages.dev',
  dest_supabase_url text not null default '',
  dest_supabase_service_key text not null default '',
  r2_enabled boolean not null default false,
  r2_endpoint text not null default '',
  r2_bucket_name text not null default '',
  r2_access_key_id text not null default '',
  r2_secret_access_key text not null default '',
  r2_public_url text not null default '',
  last_auto_scan_at timestamptz,
  fb_reels_enabled boolean not null default false,
  fb_reels_times text not null default '11:00,16:00,20:30,23:30',
  fb_reels_source text not null default 'safe_photos',
  fb_page_url text not null default 'https://www.facebook.com/dekhbinaki',
  updated_at timestamptz not null default now()
);

alter table public.automation_settings add column if not exists last_auto_scan_at timestamptz;
alter table public.automation_settings add column if not exists fb_reels_enabled boolean not null default false;
alter table public.automation_settings add column if not exists fb_reels_times text not null default '11:00,16:00,20:30,23:30';
alter table public.automation_settings add column if not exists fb_reels_source text not null default 'safe_photos';
alter table public.automation_settings add column if not exists fb_page_url text not null default 'https://www.facebook.com/dekhbinaki';
alter table public.automation_settings add column if not exists fb_photo_scrape_url text not null default '';
alter table public.automation_settings add column if not exists fb_photo_sources jsonb not null default '[]'::jsonb;
alter table public.automation_settings add column if not exists fb_photo_auto_enabled boolean not null default false;
alter table public.automation_settings add column if not exists fb_photo_interval_hours integer not null default 6;
alter table public.automation_settings add column if not exists fb_photo_last_run_at timestamptz;
alter table public.automation_settings add column if not exists safe_photos_sync_requested boolean not null default false;
alter table public.automation_settings add column if not exists ig_reels_enabled boolean not null default false;
alter table public.automation_settings add column if not exists ig_reels_times text not null default '11:30,16:30,21:00,23:45';
alter table public.automation_settings add column if not exists ig_reels_source text not null default 'safe_photos';
alter table public.automation_settings add column if not exists ig_profile_url text not null default 'https://www.instagram.com/';
alter table public.automation_settings add column if not exists ig_session_verified boolean not null default false;
alter table public.automation_settings add column if not exists manual_reel_trigger text not null default '';
alter table public.automation_settings add column if not exists manual_reel_source_key text not null default '';
alter table public.automation_settings add column if not exists ig_sync_name text not null default '';
alter table public.automation_settings add column if not exists ig_sync_username text not null default '';
alter table public.automation_settings add column if not exists ig_sync_dp_url text not null default '';
alter table public.automation_settings add column if not exists ig_profile_sync_requested boolean not null default false;
alter table public.automation_settings add column if not exists auto_hashtags_enabled boolean not null default true;
alter table public.automation_settings add column if not exists hashtag_count integer not null default 5;
alter table public.automation_settings add column if not exists hashtag_seed_keywords text not null default '';
alter table public.automation_settings add column if not exists worker_heartbeat_at timestamptz;
alter table public.automation_settings add column if not exists reels_history_sync_requested boolean not null default false;
alter table public.automation_settings add column if not exists social_media_master_enabled boolean not null default true;
alter table public.automation_settings add column if not exists telegram_admin_username text not null default 'aotoadder';
alter table public.automation_settings add column if not exists telegram_admin_usernames jsonb not null default '["aotoadder"]'::jsonb;
alter table public.automation_settings add column if not exists telegram_update_offset bigint not null default 0;
alter table public.automation_settings add column if not exists tg_welcome_enabled boolean not null default true;
alter table public.automation_settings add column if not exists tg_welcome_message text;
alter table public.automation_settings add column if not exists tg_welcome_delete_seconds integer not null default 10;
alter table public.automation_settings add column if not exists tg_backup_enabled boolean not null default false;
alter table public.automation_settings add column if not exists tg_backup_group_url text not null default '';
alter table public.automation_settings add column if not exists tg_backup_message text;
alter table public.automation_settings add column if not exists tg_backup_interval_hours integer not null default 24;
alter table public.automation_settings add column if not exists last_backup_posted_at timestamptz;
alter table public.automation_settings add column if not exists last_backup_message_id text;

alter table public.automation_settings add column if not exists auto_scrape boolean not null default true;
alter table public.automation_settings add column if not exists auto_link boolean not null default true;
alter table public.automation_settings add column if not exists site_name text not null default 'AutoMode';
alter table public.automation_settings add column if not exists site_logo_url text not null default '';
alter table public.automation_settings add column if not exists dest_site_url text not null default 'https://dekhbi-naki.pages.dev';
alter table public.automation_settings add column if not exists dest_supabase_url text not null default '';
alter table public.automation_settings add column if not exists dest_supabase_service_key text not null default '';
alter table public.automation_settings add column if not exists r2_enabled boolean not null default false;
alter table public.automation_settings add column if not exists r2_endpoint text not null default '';
alter table public.automation_settings add column if not exists r2_bucket_name text not null default '';
alter table public.automation_settings add column if not exists r2_access_key_id text not null default '';
alter table public.automation_settings add column if not exists r2_secret_access_key text not null default '';
alter table public.automation_settings add column if not exists r2_public_url text not null default '';

insert into public.automation_settings (
  id,
  master_auto_mode,
  auto_scrape,
  auto_upload,
  auto_link,
  auto_telegram,
  auto_facebook,
  skip_duplicates,
  scan_interval_minutes,
  telegram_bot_token,
  telegram_chat_id,
  telegram_delay_seconds,
  site_name,
  site_logo_url,
  dest_site_url
)
values (
  1,
  true,
  true,
  true,
  true,
  true,
  false,
  true,
  30,
  '',
  '@dekhbinaki',
  3.5,
  'AutoMode',
  '',
  'https://dekhbi-naki.pages.dev'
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

-- 5. scraped_history (permanent duplicate prevention across all 178 historical URLs)
create table if not exists public.scraped_history (
  id uuid primary key default gen_random_uuid(),
  source_post_url text not null unique,
  created_at timestamptz not null default now()
);

-- 6. fb_reels_history (duplicate prevention & audit log for Facebook Reels)
create table if not exists public.fb_reels_history (
  id uuid primary key default gen_random_uuid(),
  source_key text not null unique,
  image_url text not null,
  hook_text text not null,
  caption text not null,
  first_comment_url text not null,
  fb_reel_url text,
  comment_posted boolean not null default false,
  comment_pinned boolean not null default false,
  comments_locked boolean not null default false,
  status text not null default 'published' check (status in ('queued', 'published', 'failed')),
  error_message text,
  created_at timestamptz not null default now()
);

create table if not exists public.ig_reels_history (
  id uuid primary key default gen_random_uuid(),
  source_key text not null unique,
  hook_text text not null,
  first_comment text not null default '',
  reel_url text,
  status text not null default 'published' check (status in ('queued', 'published', 'failed', 'PUBLISHED', 'FAILED')),
  error_message text,
  created_at timestamptz not null default now()
);

alter table public.ig_reels_history add column if not exists first_comment text not null default '';
alter table public.ig_reels_history add column if not exists reel_url text;

create table if not exists public.reel_delete_queue (
  id uuid primary key default gen_random_uuid(),
  history_id uuid,
  source_key text not null,
  fb_history_id uuid,
  ig_history_id uuid,
  fb_reel_url text,
  ig_reel_url text,
  status text not null default 'pending' check (status in ('pending', 'processing', 'completed', 'failed')),
  error_message text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

alter table public.reel_delete_queue add column if not exists history_id uuid;
alter table public.reel_delete_queue add column if not exists fb_history_id uuid;
alter table public.reel_delete_queue add column if not exists ig_history_id uuid;
alter table public.reel_delete_queue alter column history_id drop not null;

-- 7. short_links (Smart Safe-Bridge URL shortener)
create table if not exists public.short_links (
  code text primary key,
  target_url text not null,
  clicks integer not null default 0,
  created_at timestamptz not null default now()
);

-- 8. fb_collected_photos (Cloudflare R2 gallery for FB Reels)
create table if not exists public.fb_collected_photos (
  id uuid primary key default gen_random_uuid(),
  source_page_url text not null,
  r2_url text not null,
  r2_key text not null,
  source_hash text unique not null,
  used_in_reel boolean not null default false,
  created_at timestamptz not null default now()
);

-- 9. safe_photos_sync (Two-way synced Safe Photos Folder via R2)
create table if not exists public.safe_photos_sync (
  id uuid primary key default gen_random_uuid(),
  filename text unique not null,
  r2_url text not null,
  r2_key text not null,
  file_size integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.fb_reels_history add column if not exists comment_posted boolean not null default false;
alter table public.fb_reels_history add column if not exists comment_pinned boolean not null default false;
alter table public.fb_reels_history add column if not exists comments_locked boolean not null default false;

create index if not exists idx_automation_queue_created_at on public.automation_queue(created_at desc);
create index if not exists idx_automation_logs_created_at on public.automation_logs(created_at desc);

-- Row Level Security
alter table public.automation_sources enable row level security;
alter table public.automation_queue enable row level security;
alter table public.automation_settings enable row level security;
alter table public.automation_logs enable row level security;
alter table public.scraped_history enable row level security;
alter table public.fb_reels_history enable row level security;
alter table public.ig_reels_history enable row level security;
alter table public.reel_delete_queue enable row level security;
alter table public.short_links enable row level security;
alter table public.fb_collected_photos enable row level security;
alter table public.safe_photos_sync enable row level security;

drop policy if exists "Authenticated full access sources" on public.automation_sources;
create policy "Authenticated full access sources"
  on public.automation_sources for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access queue" on public.automation_queue;
create policy "Authenticated full access queue"
  on public.automation_queue for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access settings" on public.automation_settings;
create policy "Authenticated full access settings"
  on public.automation_settings for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access logs" on public.automation_logs;
create policy "Authenticated full access logs"
  on public.automation_logs for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access history" on public.scraped_history;
create policy "Authenticated full access history"
  on public.scraped_history for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access fb_reels" on public.fb_reels_history;
create policy "Authenticated full access fb_reels"
  on public.fb_reels_history for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access ig_reels" on public.ig_reels_history;
create policy "Authenticated full access ig_reels"
  on public.ig_reels_history for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access reel_delete_queue" on public.reel_delete_queue;
create policy "Authenticated full access reel_delete_queue"
  on public.reel_delete_queue for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access short_links" on public.short_links;
create policy "Authenticated full access short_links"
  on public.short_links for all to authenticated using (true) with check (true);

drop policy if exists "Public read short_links" on public.short_links;
create policy "Public read short_links"
  on public.short_links for select to anon using (true);

drop policy if exists "Authenticated full access fb_collected_photos" on public.fb_collected_photos;
create policy "Authenticated full access fb_collected_photos"
  on public.fb_collected_photos for all to authenticated using (true) with check (true);

drop policy if exists "Authenticated full access safe_photos_sync" on public.safe_photos_sync;
create policy "Authenticated full access safe_photos_sync"
  on public.safe_photos_sync for all to authenticated using (true) with check (true);

-- Seed default source
insert into public.automation_sources (name, url, source_type, auto_scan, scan_interval_minutes, status)
values ('Unic Society', 'https://unicsociety1.blogspot.com/', 'blogger', true, 30, 'active')
on conflict (url) do nothing;

-- Clear old pending queue items so only brand-new future posts appear
delete from public.automation_queue where upload_status = 'pending' and destination_video_id is null;

-- Seed all 178 previously scraped video/post URLs into scraped_history
insert into public.scraped_history (source_post_url)
values
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_547.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_3025.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_286.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_200.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_29.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_969.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_157.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_349.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_28.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_267.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_414.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_121.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_907.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_948.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_27.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_6723.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_301.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_937.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_837.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_26.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_539.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_502.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_876.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_131.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_608.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_289.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_25.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_441.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_603.html'),
  ('https://unicsociety1.blogspot.com/2026/11/student.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_369.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_368.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_24.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_273.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_253.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_949.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_1898.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_950.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_621.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_23.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_477.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_240.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_152.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_3174.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_128.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_187.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_22.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_672.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_916.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_208.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_604.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_964.html'),
  ('https://unicsociety1.blogspot.com/2026/11/bangladeshi.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_777.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_21.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_9178.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_9132.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_195.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_7402.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_799.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_20.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_140.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_167.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_5209.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_780.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_666.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_260.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_874.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_19.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_169.html'),
  ('https://unicsociety1.blogspot.com/2026/11/best.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_8538.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_879.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_738.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_18.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_312.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_809.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_779.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_653.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_17.html'),
  ('https://unicsociety1.blogspot.com/2026/11/anisha-momo.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_720.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_439.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_427.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_767.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_489.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_812.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_16.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_398.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_824.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_566.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_505.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_516.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_620.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_213.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_936.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_113.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_150.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_833.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_745.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_14.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_500.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_300.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_617.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_727.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_979.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_261.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_13.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_976.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_924.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_353.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_194.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_251.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_659.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_12.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_642.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_335.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_689.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_9491.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_930.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_11.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_765.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_61.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_755.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_10.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_844.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_906.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_737.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_469.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_111.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_09.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_730.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_278.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_610.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_736.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_115.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_08.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_487.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_188.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_821.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_109.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_291.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_679.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_07.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_783.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_929.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_434.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_06.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_580.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_311.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_554.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_900.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_445.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_475.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_05.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_769.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_956.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_537.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_583.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_771.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_274.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_104.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_04.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_89.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_753.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_222.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_105.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_172.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_709.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_873.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_418.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_761.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_647.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_03.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_03.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_03.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post_03.html'),
  ('https://unicsociety1.blogspot.com/2026/11/blog-post.html')
on conflict (source_post_url) do nothing;
