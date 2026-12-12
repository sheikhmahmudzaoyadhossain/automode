import { isR2Configured, mirrorUrlToR2, type R2Config } from './_r2';
import {
  cleanScrapedTitle,
  isImageUrl,
  scrapeUniversalSource,
  type SubrequestCounter,
} from './_universal_scraper';

export interface Env {
  SUPABASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  SITE_BASE_URL?: string;
}

export interface AutomationSource {
  id: string;
  name: string;
  url: string;
  source_type: 'blogger' | 'generic';
  auto_scan: boolean;
  scan_interval_minutes: number;
  last_checked_at: string | null;
  new_videos_found: number;
  status: string;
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
  facebook_status: string;
  r2_key?: string | null;
  category?: string | null;
  error_message: string | null;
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
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function getConfig(env: Env) {
  const supabaseUrl = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '';
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const siteBaseUrl = (env.SITE_BASE_URL || 'https://dekhbi-naki.pages.dev').replace(/\/+$/, '');
  return { supabaseUrl, anonKey, serviceKey, siteBaseUrl };
}

export async function requireAuth(request: Request, env: Env): Promise<boolean> {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  if (!token) return false;
  const { supabaseUrl, anonKey, serviceKey } = getConfig(env);
  const apiKey = anonKey || serviceKey;
  if (!supabaseUrl || !apiKey) return false;

  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: {
      apikey: apiKey,
      Authorization: `Bearer ${token}`,
    },
  });
  return res.ok;
}

export async function sbFetch<T = unknown>(
  env: Env,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const { supabaseUrl, serviceKey } = getConfig(env);
  if (!supabaseUrl || !serviceKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment');
  }
  const res = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase error (${res.status}): ${text}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export async function destSbFetch<T = unknown>(
  settings: AutomationSettings,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const destUrl = (settings.dest_supabase_url || '').trim().replace(/\/+$/, '');
  const destKey = (settings.dest_supabase_service_key || '').trim();
  if (!destUrl || !destKey) {
    throw new Error(
      'Destination Supabase URL or Service Role Key is not configured. Open Settings -> Destination Website & Supabase Connection.'
    );
  }
  const res = await fetch(`${destUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: destKey,
      Authorization: `Bearer ${destKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Destination Supabase error (${res.status}): ${text}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export async function addLog(
  env: Env,
  stage: 'SCRAPER' | 'UPLOADER' | 'LINK' | 'TELEGRAM' | 'SCHEDULER',
  level: 'info' | 'success' | 'warn' | 'error',
  message: string
): Promise<void> {
  try {
    await sbFetch(env, 'automation_logs', {
      method: 'POST',
      body: JSON.stringify({ stage, level, message }),
    });
  } catch {
    // Non-fatal
  }
}

export async function getSettings(env: Env): Promise<AutomationSettings> {
  const rows = await sbFetch<AutomationSettings[]>(
    env,
    'automation_settings?id=eq.1&limit=1'
  );
  if (!rows || rows.length === 0) {
    throw new Error('automation_settings row (id=1) not found. Run supabase_setup.sql first.');
  }
  return rows[0];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

function isDirectVideo(url: string): boolean {
  const clean = url.toLowerCase().split('?')[0].split('#')[0].replace(/\/+$/, '');
  return /\.(mp4|m3u8|webm|mov|mkv|avi)$/i.test(clean);
}

const VIDEO_HOSTS = [
  'blogger.com/video',
  'youtube.com',
  'youtu.be',
  'dailymotion.com',
  'vimeo.com',
  'drive.google.com',
  'streamtape.com',
  'doodstream.com',
  'mixdrop.',
  'fembed.com',
  'uqload.',
  'streamwish.',
  'voe.sx',
];

function isVideoSrc(src: string): boolean {
  const lower = src.toLowerCase();
  return isDirectVideo(lower) || VIDEO_HOSTS.some((h) => lower.includes(h));
}

function extractVideosFromHtml(html: string): string[] {
  const found = new Set<string>();
  const add = (raw: string) => {
    const clean = raw.replace(/&amp;/g, '&').trim();
    if (clean && isVideoSrc(clean)) found.add(clean);
  };

  for (const m of html.matchAll(/<iframe[^>]+(?:src|data-src)=["']([^"']{8,})["']/gi)) {
    add(m[1]);
  }
  for (const m of html.matchAll(/<(?:video|source)[^>]+(?:src|data-src)=["']([^"']{8,})["']/gi)) {
    add(m[1]);
  }
  for (const m of html.matchAll(/(https?:\/\/www\.blogger\.com\/video\.g\?token=[^\s"'<>\\]+)/gi)) {
    add(m[1]);
  }
  for (const m of html.matchAll(/(https?:\/\/[^\s"'<>\\]+\.(?:mp4|m3u8|webm)(?:\?[^\s"'<>\\]*)?)/gi)) {
    add(m[1]);
  }
  return Array.from(found);
}

function extractThumbFromHtml(html: string): string {
  const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  if (og?.[1]) return og[1].trim();

  for (const m of html.matchAll(/<img[^>]+(?:src|data-src)=["']([^"']{10,})["']/gi)) {
    const src = m[1].trim();
    if (!/1x1|pixel|tracker|spacer|avatar/i.test(src)) {
      return src;
    }
  }
  return '';
}

export async function scrapeSource(
  env: Env,
  source: AutomationSource,
  skipDuplicates = true,
  triggerType: 'Manual' | 'Auto (30-min)' = 'Manual',
  r2Cfg?: R2Config
): Promise<{
  scraped: number;
  inserted: number;
  skipped: number;
  has_more_scrape: boolean;
  remaining_scrape_estimate: number;
}> {
  await sbFetch(env, `automation_sources?id=eq.${source.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'scanning' }),
  });

  let scraped = 0;
  let inserted = 0;
  let skipped = 0;
  let originLabel = source.url;

  try {
    originLabel = new URL(source.url).origin;
  } catch {
    originLabel = source.url.replace(/\/+$/, '');
  }

  try {
    const fetchActiveQueueUrls = async (): Promise<Set<string>> => {
      const urls = new Set<string>();
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const rows = await sbFetch<Array<{ source_post_url: string }>>(
          env,
          `automation_queue?select=source_post_url&limit=${pageSize}&offset=${offset}`
        );
        if (!rows || rows.length === 0) break;
        for (const r of rows) {
          if (r.source_post_url) {
            const rawUrl = String(r.source_post_url).trim();
            urls.add(rawUrl);
            urls.add(rawUrl.replace(/\/+$/, ''));
          }
        }
        if (rows.length < pageSize) break;
      }
      return urls;
    };

    const existingUrls = skipDuplicates ? await fetchActiveQueueUrls() : new Set<string>();

    const counter: SubrequestCounter = { count: 2, limit: 20 };
    const maxBatch = r2Cfg?.r2_enabled && isR2Configured(r2Cfg) ? 5 : 25;
    const result = await scrapeUniversalSource(source.url, existingUrls, maxBatch, counter);
    scraped = result.scraped;
    skipped = result.skipped;

    const useR2 = Boolean(r2Cfg?.r2_enabled && isR2Configured(r2Cfg));
    const toInsert = [];
    for (const item of result.candidates) {
      let finalThumb = item.thumbnail_url;
      let r2Key: string | null = null;
      if (useR2 && r2Cfg && counter.count + 2 <= counter.limit) {
        try {
          counter.count += 2;
          const mirrored = await mirrorUrlToR2(r2Cfg, item.thumbnail_url, 'thumbnails');
          if (mirrored) {
            finalThumb = mirrored.publicUrl;
            r2Key = mirrored.r2Key;
          }
        } catch {
          // Keep original thumbnail URL if mirroring fails
        }
      }

      // Cap R2 mirroring to up to 5 content images per post and respect hard subrequest limit (20)
      let mirroredContentImages = 0;
      const finalParts: string[] = [];
      for (const partUrl of item.video_parts) {
        if (
          useR2 &&
          r2Cfg &&
          isImageUrl(partUrl) &&
          mirroredContentImages < 5 &&
          counter.count + 2 <= counter.limit
        ) {
          try {
            counter.count += 2;
            const mirroredPart = await mirrorUrlToR2(r2Cfg, partUrl, 'thumbnails');
            if (mirroredPart) {
              mirroredContentImages++;
              finalParts.push(mirroredPart.publicUrl);
              continue;
            }
          } catch {
            // Fallback to original image URL
          }
        }
        finalParts.push(partUrl);
      }

      toInsert.push({
        source_id: source.id,
        source_post_url: item.source_post_url,
        title: cleanScrapedTitle(item.title, item.source_post_url, source.name),
        thumbnail_url: finalThumb,
        r2_key: r2Key,
        video_parts: finalParts,
        upload_status: 'pending',
        link_status: 'pending',
        telegram_status: 'pending',
        facebook_status: 'pending',
      });
    }

    // Deduplicate toInsert within batch by source_post_url
    const seenBatchUrls = new Set<string>();
    const dedupedInsert: typeof toInsert = [];
    for (const row of toInsert) {
      const key = String(row.source_post_url || '').trim();
      if (!key || seenBatchUrls.has(key)) {
        skipped++;
        continue;
      }
      seenBatchUrls.add(key);
      dedupedInsert.push(row);
    }

    if (dedupedInsert.length > 0) {
      try {
        const insertedRows = await sbFetch<AutomationQueueItem[]>(
          env,
          'automation_queue?on_conflict=source_post_url',
          {
            method: 'POST',
            headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
            body: JSON.stringify(dedupedInsert),
          }
        );
        inserted = Array.isArray(insertedRows) ? insertedRows.length : dedupedInsert.length;
        skipped += Math.max(0, dedupedInsert.length - inserted);
      } catch (insErr) {
        const msg = insErr instanceof Error ? insErr.message : String(insErr);
        if (msg.includes('409') || msg.includes('23505')) {
          for (const row of dedupedInsert) {
            try {
              const r = await sbFetch<AutomationQueueItem[]>(
                env,
                'automation_queue?on_conflict=source_post_url',
                {
                  method: 'POST',
                  headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
                  body: JSON.stringify(row),
                }
              );
              if (Array.isArray(r) && r.length > 0) inserted += r.length;
              else skipped++;
            } catch (rowErr) {
              const rmsg = rowErr instanceof Error ? rowErr.message : String(rowErr);
              if (rmsg.includes('409') || rmsg.includes('23505')) {
                skipped++;
              } else {
                throw rowErr;
              }
            }
          }
        } else {
          throw insErr;
        }
      }
    }

    await sbFetch(env, `automation_sources?id=eq.${source.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: 'active',
        last_checked_at: new Date().toISOString(),
        new_videos_found: inserted,
      }),
    });

    await addLog(
      env,
      'SCRAPER',
      inserted > 0 ? 'success' : 'info',
      `[${triggerType}] [${source.name} | ${originLabel}] (${result.strategy}) Scraped ${scraped} posts — ${inserted} new content, ${skipped} duplicates skipped.`
    );

    return {
      scraped,
      inserted,
      skipped,
      has_more_scrape: result.has_more_scrape,
      remaining_scrape_estimate: result.remaining_scrape_estimate,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sbFetch(env, `automation_sources?id=eq.${source.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'error', last_checked_at: new Date().toISOString() }),
    });
    await addLog(env, 'SCRAPER', 'error', `[${source.name}] Scrape failed: ${msg}`);
    throw err;
  }
}

export async function uploadQueueItem(
  env: Env,
  item: AutomationQueueItem,
  settings: AutomationSettings
): Promise<AutomationQueueItem> {
  const { siteBaseUrl } = getConfig(env);
  const destSiteBase = (settings.dest_site_url || siteBaseUrl).trim().replace(/\/+$/, '');

  try {
    // Re-check fresh queue state to prevent concurrent worker double-uploads
    const [fresh] = await sbFetch<AutomationQueueItem[]>(
      env,
      `automation_queue?id=eq.${item.id}&select=id,upload_status,destination_video_id,destination_url&limit=1`
    );
    if (fresh && fresh.upload_status === 'uploaded' && fresh.destination_video_id) {
      return fresh;
    }

    const cleanTitle = cleanScrapedTitle(item.title, item.source_post_url);
    const finalTitle = cleanTitle || 'Official Collection';

    // Check destination website videos table for an existing matching title + thumbnail
    let existingDestId: string | null = null;
    try {
      const existingMatches = await destSbFetch<Array<{ id: string; thumbnail_url?: string }>>(
        settings,
        `videos?title=eq.${encodeURIComponent(finalTitle)}&select=id,thumbnail_url&limit=5`
      );
      const exactMatch = (existingMatches || []).find(
        (v) =>
          (v.thumbnail_url || '').trim() === (item.thumbnail_url || '').trim() ||
          !item.thumbnail_url
      );
      if (exactMatch?.id) {
        existingDestId = exactMatch.id;
      }
    } catch {
      // Proceed if lookup fails
    }

    if (existingDestId) {
      const destinationUrl = `${destSiteBase}/v/${existingDestId}`;
      const nextLinkStatus = settings.auto_link ? 'ready' : 'pending';
      const [updated] = await sbFetch<AutomationQueueItem[]>(
        env,
        `automation_queue?id=eq.${item.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            destination_video_id: existingDestId,
            destination_url: destinationUrl,
            upload_status: 'uploaded',
            link_status: nextLinkStatus,
            error_message: null,
            updated_at: new Date().toISOString(),
          }),
        }
      );
      return updated;
    }

    const baseSlug = slugify(cleanTitle) || 'video';
    const slug = `${baseSlug}-${Math.random().toString(36).substring(2, 7)}`;

    const isTelegramInbox =
      (item.source_post_url || '').startsWith('https://t.me/inbox/') ||
      (item.category || '').trim().toLowerCase() === 'telegram';
    let targetCategory = (item.category || '').trim() || (isTelegramInbox ? 'Telegram' : 'New Collasion');
    if (isTelegramInbox || targetCategory.toLowerCase() === 'telegram') {
      try {
        const destCategories = await destSbFetch<Array<{ name?: string; slug?: string }>>(
          settings,
          'categories?select=name,slug'
        );
        const matched = (destCategories || []).find(
          (c) =>
            (c.slug || '').trim().toLowerCase() === 'telegram' ||
            (c.name || '').trim().toLowerCase() === 'telegram'
        );
        if (matched?.name) {
          targetCategory = matched.name;
        }
      } catch {
        // Destination site may not expose a categories table; keep 'Telegram'
      }
    }

    const [createdVideo] = await destSbFetch<Array<{ id: string }>>(settings, 'videos', {
      method: 'POST',
      body: JSON.stringify({
        title: cleanTitle || 'Official Collection',
        slug,
        thumbnail_url: item.thumbnail_url,
        category: targetCategory,
        description: null,
        main_video_url: null,
        video_type: 'embed',
        custom_ad_link: null,
        duration: '00:00',
        is_featured: false,
        is_fresh: true,
        is_published: true,
      }),
    });

    if (!createdVideo?.id) {
      throw new Error('Failed to insert video into destination videos table');
    }

    const parts = Array.isArray(item.video_parts) ? item.video_parts : [];
    if (parts.length > 0) {
      const subRows = parts.map((url, idx) => ({
        video_id: createdVideo.id,
        title: `Part ${idx + 1}`,
        video_url: url,
        video_type: isDirectVideo(url) ? 'direct' : 'embed',
        thumbnail_url: isImageUrl(url) ? url : null,
        sort_order: idx,
      }));
      await destSbFetch(settings, 'sub_videos', {
        method: 'POST',
        body: JSON.stringify(subRows),
      });
    }

    const destinationUrl = `${destSiteBase}/v/${createdVideo.id}`;
    const nextLinkStatus = settings.auto_link ? 'ready' : 'pending';

    const [updated] = await sbFetch<AutomationQueueItem[]>(
      env,
      `automation_queue?id=eq.${item.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          destination_video_id: createdVideo.id,
          destination_url: destinationUrl,
          upload_status: 'uploaded',
          link_status: nextLinkStatus,
          error_message: null,
          updated_at: new Date().toISOString(),
        }),
      }
    );

    await addLog(
      env,
      'UPLOADER',
      'success',
      `Uploaded "${item.title}" (${parts.length} parts) -> ${destinationUrl}`
    );

    return updated;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sbFetch(env, `automation_queue?id=eq.${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        upload_status: 'failed',
        error_message: msg,
        updated_at: new Date().toISOString(),
      }),
    });
    await addLog(env, 'UPLOADER', 'error', `Upload failed for "${item.title}": ${msg}`);
    throw err;
  }
}

export async function postQueueItemToTelegram(
  env: Env,
  item: AutomationQueueItem,
  settings: AutomationSettings
): Promise<AutomationQueueItem> {
  const botToken = (settings.telegram_bot_token || env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (settings.telegram_chat_id || env.TELEGRAM_CHAT_ID || '@dekhbinaki').trim();

  if (!botToken) {
    throw new Error('Telegram Bot Token is not configured in Settings or environment.');
  }
  if (!item.destination_url) {
    throw new Error('Cannot post to Telegram before video is uploaded (missing destination_url).');
  }

  // Check if another queue row with same source_post_url already posted to Telegram
  if (item.source_post_url) {
    try {
      const dupPosted = await sbFetch<AutomationQueueItem[]>(
        env,
        `automation_queue?source_post_url=eq.${encodeURIComponent(item.source_post_url)}&telegram_status=eq.posted&select=id,telegram_message_id&limit=1`
      );
      if (dupPosted && dupPosted.length > 0 && dupPosted[0].id !== item.id) {
        const [synced] = await sbFetch<AutomationQueueItem[]>(
          env,
          `automation_queue?id=eq.${item.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              telegram_status: 'posted',
              telegram_message_id: dupPosted[0].telegram_message_id || null,
              updated_at: new Date().toISOString(),
            }),
          }
        );
        return synced || item;
      }
    } catch {
      // Proceed to atomic claim
    }
  }

  // Atomic compare-and-swap claim on telegram_message_id so concurrent workers never double-post
  const claimToken = `claiming:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  const claimed = await sbFetch<AutomationQueueItem[]>(
    env,
    `automation_queue?id=eq.${item.id}&telegram_status=eq.pending&telegram_message_id=is.null`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        telegram_message_id: claimToken,
        updated_at: new Date().toISOString(),
      }),
    }
  );
  if (!claimed || claimed.length === 0) {
    const [latest] = await sbFetch<AutomationQueueItem[]>(
      env,
      `automation_queue?id=eq.${item.id}&limit=1`
    );
    return latest || item;
  }

  const rawThumb = (item.thumbnail_url || '').trim();
  const thumbUrl = rawThumb.startsWith('http://')
    ? `https://${rawThumb.slice('http://'.length)}`
    : rawThumb;

  const payload = {
    chat_id: chatId,
    parse_mode: 'HTML',
    text: `<blockquote><tg-spoiler>${escapeHtml(item.destination_url)}</tg-spoiler></blockquote>`,
    ...(thumbUrl.startsWith('https://')
      ? {
          link_preview_options: {
            is_disabled: false,
            url: thumbUrl,
            prefer_large_media: true,
            show_above_text: false,
          },
        }
      : {}),
  };

  try {
    while (true) {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = (await res.json()) as {
      ok: boolean;
      result?: { message_id?: number };
      description?: string;
      parameters?: { retry_after?: number };
    };

    if (!data.ok) {
      if (res.status === 429 && data.parameters?.retry_after) {
        await new Promise((r) => setTimeout(r, (data.parameters!.retry_after! + 1) * 1000));
        continue;
      }
      throw new Error(data.description || `Telegram HTTP ${res.status}`);
    }

    const msgId = String(data.result?.message_id ?? '');

    const [updated] = await sbFetch<AutomationQueueItem[]>(
      env,
      `automation_queue?id=eq.${item.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          telegram_status: 'posted',
          telegram_message_id: msgId,
          error_message: null,
          updated_at: new Date().toISOString(),
        }),
      }
    );

    await addLog(
      env,
      'TELEGRAM',
      'success',
      `Posted to ${chatId} (msg_id=${msgId}): ${item.destination_url}`
    );

    return updated;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sbFetch(env, `automation_queue?id=eq.${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        telegram_status: 'failed',
        telegram_message_id: null,
        error_message: msg,
        updated_at: new Date().toISOString(),
      }),
    });
    await addLog(env, 'TELEGRAM', 'error', `Telegram post failed: ${msg}`);
    throw err;
  }
}
