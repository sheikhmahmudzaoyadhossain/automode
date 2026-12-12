export type NavTab =
  | 'scraper'
  | 'uploader'
  | 'links'
  | 'telegram'
  | 'facebook'
  | 'history'
  | 'r2'
  | 'settings';

export interface AutomationSource {
  id: string;
  name: string;
  url: string;
  source_type: 'auto' | 'blogger' | 'generic';
  auto_scan: boolean;
  scan_interval_minutes: number;
  last_checked_at: string | null;
  new_videos_found: number;
  status: 'active' | 'paused' | 'scanning' | 'error';
  created_at: string;
}

export interface AutomationQueueItem {
  id: string;
  source_id: string | null;
  source_post_url: string;
  title: string;
  thumbnail_url: string;
  video_parts: string[];
  destination_video_id: string | null;
  destination_url: string | null;
  upload_status: 'pending' | 'uploaded' | 'failed';
  link_status: 'pending' | 'ready';
  telegram_status: 'pending' | 'posted' | 'failed';
  telegram_message_id: string | null;
  facebook_status: 'pending' | 'disabled';
  r2_key?: string | null;
  category?: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface AutomationSettings {
  id: number;
  master_auto_mode: boolean;
  auto_scrape: boolean;
  auto_upload: boolean;
  auto_link: boolean;
  auto_telegram: boolean;
  auto_facebook: boolean;
  skip_duplicates: boolean;
  scan_interval_minutes: number;
  telegram_bot_token: string;
  telegram_chat_id: string;
  telegram_delay_seconds: number;
  telegram_admin_username?: string;
  telegram_admin_usernames?: string[];
  telegram_update_offset?: number;
  tg_welcome_enabled?: boolean;
  tg_welcome_message?: string;
  tg_welcome_delete_seconds?: number;
  tg_backup_enabled?: boolean;
  tg_backup_group_url?: string;
  tg_backup_message?: string;
  tg_backup_interval_hours?: number;
  last_backup_posted_at?: string | null;
  last_backup_message_id?: string | null;
  site_name: string;
  site_logo_url: string;
  dest_site_url: string;
  dest_supabase_url: string;
  dest_supabase_service_key: string;
  r2_enabled: boolean;
  r2_endpoint: string;
  r2_bucket_name: string;
  r2_access_key_id: string;
  r2_secret_access_key: string;
  r2_public_url: string;
  last_auto_scan_at?: string | null;
  fb_reels_enabled?: boolean;
  fb_reels_times?: string;
  fb_reels_source?: 'safe_photos' | 'website_thumbs' | 'fb_collected_r2';
  fb_page_url?: string;
  fb_photo_scrape_url?: string;
  fb_photo_sources?: string[];
  fb_photo_auto_enabled?: boolean;
  fb_photo_interval_hours?: number;
  fb_photo_last_run_at?: string | null;
  ig_reels_enabled?: boolean;
  ig_reels_times?: string;
  ig_reels_source?: 'safe_photos' | 'website_thumbs';
  ig_profile_url?: string;
  ig_session_verified?: boolean;
  ig_sync_name?: string;
  ig_sync_username?: string;
  ig_sync_dp_url?: string;
  ig_profile_sync_requested?: boolean;
  auto_hashtags_enabled?: boolean;
  hashtag_count?: number;
  hashtag_seed_keywords?: string;
  manual_reel_trigger?: string;
  manual_reel_source_key?: string;
  worker_heartbeat_at?: string | null;
  reels_history_sync_requested?: boolean;
  social_media_master_enabled?: boolean;
  updated_at: string;
}

export interface FbCollectedPhoto {
  id: string;
  source_page_url: string;
  r2_url: string;
  r2_key: string;
  source_hash: string;
  used_in_reel: boolean;
  created_at: string;
}

export interface SafePhotoSyncItem {
  id: string;
  filename: string;
  r2_url: string;
  r2_key: string;
  file_size: number;
  created_at: string;
}

export interface FbReelHistoryItem {
  id: string;
  source_key: string;
  image_url: string;
  hook_text: string;
  caption: string;
  first_comment_url: string;
  fb_reel_url: string | null;
  status: 'queued' | 'published' | 'failed';
  error_message: string | null;
  created_at: string;
}

export interface IgReelHistoryItem {
  id: string;
  source_key: string;
  image_url?: string;
  hook_text: string;
  caption?: string;
  first_comment?: string;
  first_comment_url?: string;
  reel_url?: string | null;
  ig_reel_url?: string | null;
  comment_posted?: boolean;
  status: 'queued' | 'published' | 'failed' | 'PUBLISHED' | 'FAILED';
  error_message: string | null;
  created_at: string;
}

export interface ReelDeleteQueueItem {
  id: string;
  source_key: string;
  fb_history_id: string | null;
  ig_history_id: string | null;
  fb_reel_url: string | null;
  ig_reel_url: string | null;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  error_message: string | null;
  created_at: string;
}

export interface AutomationLog {
  id: string;
  stage: 'SCRAPER' | 'UPLOADER' | 'LINK' | 'TELEGRAM' | 'SCHEDULER';
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
  created_at: string;
}
