/**
 * AutoMode 30-Minute Background Worker (Node 20+ ESM)
 * Supports Dual-Supabase Architecture + Per-Stage Auto/Manual Gates + R2 Mirroring + scraped_history.
 */
import { AwsClient } from 'aws4fetch';
import { webcrypto } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import { cleanScrapedTitle, isImageUrl, scrapeUniversalSource } from './universal_scraper.mjs';

// Prefer IPv4 on VPS environments where IPv6 routes time out (prevents AggregateError [ETIMEDOUT])
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Ignore on older runtimes
}
try {
  if (typeof net.setDefaultAutoSelectFamily === 'function') {
    net.setDefaultAutoSelectFamily(false);
  }
} catch {
  // Ignore
}

const subtleCrypto = globalThis.crypto?.subtle || webcrypto.subtle;

function isR2Configured(cfg) {
  return Boolean(
    cfg.r2_endpoint?.trim() &&
      cfg.r2_bucket_name?.trim() &&
      cfg.r2_access_key_id?.trim() &&
      cfg.r2_secret_access_key?.trim() &&
      cfg.r2_public_url?.trim()
  );
}

async function mirrorUrlToR2(cfg, sourceUrl, folder = 'thumbnails') {
  if (!cfg?.r2_enabled || !isR2Configured(cfg)) return null;
  const trimmed = (sourceUrl || '').trim();
  if (!trimmed) return null;
  const pub = cfg.r2_public_url.trim().replace(/\/+$/, '');
  if (trimmed.startsWith(`${pub}/`)) {
    return { publicUrl: trimmed, r2Key: trimmed.slice(pub.length + 1) };
  }
  const res = await fetch(trimmed, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AutoModeR2/1.0)' },
  });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const ct = res.headers.get('content-type') || 'image/jpeg';
  const buf = await res.arrayBuffer();
  let ext = 'jpg';
  if (ct.includes('png')) ext = 'png';
  else if (ct.includes('webp')) ext = 'webp';
  else if (ct.includes('gif')) ext = 'gif';
  const hashBuf = await subtleCrypto.digest('SHA-256', new TextEncoder().encode(trimmed));
  const hash = Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 24);
  const key = `${folder}/${hash}.${ext}`;
  const client = new AwsClient({
    accessKeyId: cfg.r2_access_key_id.trim(),
    secretAccessKey: cfg.r2_secret_access_key.trim(),
    service: 's3',
    region: 'auto',
  });
  const endpoint = cfg.r2_endpoint.trim().replace(/\/+$/, '');
  const bucket = cfg.r2_bucket_name.trim().replace(/^\/+|\/+$/g, '');
  const putRes = await client.fetch(`${endpoint}/${bucket}/${key}`, {
    method: 'PUT',
    headers: { 'Content-Type': ct, 'Cache-Control': 'public, max-age=31536000' },
    body: buf,
  });
  if (!putRes.ok) throw new Error(`R2 PUT failed (${putRes.status})`);
  return { publicUrl: `${pub}/${key}`, r2Key: key };
}

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SITE_BASE_URL = (process.env.SITE_BASE_URL || 'https://dekhbi-naki.pages.dev').replace(/\/+$/, '');
const FORCE = process.argv.includes('--force');
const DUE_SCRAPE = process.argv.includes('--due-scrape');
const SKIP_SCRAPE = process.argv.includes('--skip-scrape');
const IS_MANUAL_DISPATCH = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' || FORCE;

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.');
  process.exit(1);
}

function isTransientNetworkError(err) {
  if (!err) return false;
  const code = err.code || err.cause?.code || '';
  if (
    ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(
      String(code)
    )
  ) {
    return true;
  }
  if (err.name === 'AggregateError' || err.name === 'AbortError' || err.name === 'TimeoutError') {
    return true;
  }
  if (Array.isArray(err.errors) && err.errors.some((sub) => isTransientNetworkError(sub))) {
    return true;
  }
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('timeout')
  );
}

async function fetchWithRetry(url, init = {}, { attempts = 4, timeoutMs = 25000 } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const signal = init.signal || (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined);
      return await fetch(url, { ...init, ...(signal ? { signal } : {}) });
    } catch (err) {
      lastErr = err;
      if (!isTransientNetworkError(err) || i === attempts) {
        throw err;
      }
      const delayMs = 1500 * Math.pow(2, i - 1);
      console.warn(`[NET] Transient fetch error (${err.code || err.name || err.message}), retrying ${i}/${attempts - 1} in ${delayMs}ms...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

async function sbFetch(path, init = {}) {
  const res = await fetchWithRetry(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  }
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

async function destSbFetch(settings, path, init = {}) {
  const destUrl = (settings.dest_supabase_url || '').trim().replace(/\/+$/, '');
  const destKey = (settings.dest_supabase_service_key || '').trim();
  if (!destUrl || !destKey) {
    throw new Error('Destination Supabase URL or Service Role Key is not configured in automation_settings.');
  }
  const res = await fetchWithRetry(`${destUrl}/rest/v1/${path}`, {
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
    throw new Error(`Destination Supabase ${res.status}: ${await res.text()}`);
  }
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

async function addLog(stage, level, message) {
  console.log(`[${stage}] [${level.toUpperCase()}] ${message}`);
  try {
    await sbFetch('automation_logs', {
      method: 'POST',
      body: JSON.stringify({ stage, level, message }),
    });
  } catch {
    // Non-fatal
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function slugify(text) {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

function isDirectVideo(url) {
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

function isVideoSrc(src) {
  const lower = src.toLowerCase();
  return isDirectVideo(lower) || VIDEO_HOSTS.some((h) => lower.includes(h));
}

function extractVideosFromHtml(html) {
  const found = new Set();
  const add = (raw) => {
    const clean = raw.replace(/&amp;/g, '&').trim();
    if (clean && isVideoSrc(clean)) found.add(clean);
  };
  for (const m of html.matchAll(/<iframe[^>]+(?:src|data-src)=["']([^"']{8,})["']/gi)) add(m[1]);
  for (const m of html.matchAll(/<(?:video|source)[^>]+(?:src|data-src)=["']([^"']{8,})["']/gi)) add(m[1]);
  for (const m of html.matchAll(/(https?:\/\/www\.blogger\.com\/video\.g\?token=[^\s"'<>\\]+)/gi)) add(m[1]);
  for (const m of html.matchAll(/(https?:\/\/[^\s"'<>\\]+\.(?:mp4|m3u8|webm)(?:\?[^\s"'<>\\]*)?)/gi)) add(m[1]);
  return Array.from(found);
}

function extractThumbFromHtml(html) {
  const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  if (og?.[1]) return og[1].trim();
  for (const m of html.matchAll(/<img[^>]+(?:src|data-src)=["']([^"']{10,})["']/gi)) {
    const src = m[1].trim();
    if (!/1x1|pixel|tracker|spacer|avatar/i.test(src)) return src;
  }
  return '';
}

async function scrapeSource(source, skipDuplicates, triggerType = 'Auto (30-min)', settings = null) {
  await sbFetch(`automation_sources?id=eq.${source.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'scanning' }),
  });

  let originLabel = source.url;
  try {
    originLabel = new URL(source.url).origin;
  } catch {
    originLabel = source.url.replace(/\/+$/, '');
  }

  try {
    const fetchActiveQueueIndex = async () => {
      const urls = new Set();
      const titles = new Set();
      const fingerprints = new Set();
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const rows = await sbFetch(
          `automation_queue?select=source_post_url,title,video_parts&limit=${pageSize}&offset=${offset}`
        );
        if (!rows || rows.length === 0) break;
        for (const r of rows) {
          if (r.source_post_url) {
            const rawUrl = String(r.source_post_url).trim();
            urls.add(rawUrl);
            urls.add(rawUrl.replace(/\/+$/, ''));
          }
          const t = String(r.title || '').trim().toLowerCase();
          if (
            t &&
            !['official collection', 'telegram upload', 'dn - official', 'dn official'].includes(t) &&
            !t.startsWith('video part ')
          ) {
            titles.add(t);
          }
          if (Array.isArray(r.video_parts) && r.video_parts.length > 0) {
            fingerprints.add(r.video_parts.map((p) => String(p).trim()).join('|'));
          }
        }
        if (rows.length < pageSize) break;
      }
      return { urls, titles, fingerprints };
    };

    const queueIndex = skipDuplicates
      ? await fetchActiveQueueIndex()
      : { urls: new Set(), titles: new Set(), fingerprints: new Set() };
    const existingUrls = queueIndex.urls;

    const result = await scrapeUniversalSource(source.url, existingUrls, 250);
    let skipped = result.skipped;
    const toInsert = [];

    for (const item of result.candidates) {
      const cleanedTitle = cleanScrapedTitle(item.title, item.source_post_url, source.name);
      const normTitle = String(cleanedTitle || '').trim().toLowerCase();
      const fp = Array.isArray(item.video_parts)
        ? item.video_parts.map((p) => String(p).trim()).join('|')
        : '';
      if (
        skipDuplicates &&
        ((normTitle && queueIndex.titles.has(normTitle)) || (fp && queueIndex.fingerprints.has(fp)))
      ) {
        skipped++;
        continue;
      }
      let finalThumb = item.thumbnail_url;
      let r2Key = null;
      if (settings?.r2_enabled && isR2Configured(settings)) {
        try {
          const mirrored = await mirrorUrlToR2(settings, item.thumbnail_url, 'thumbnails');
          if (mirrored) {
            finalThumb = mirrored.publicUrl;
            r2Key = mirrored.r2Key;
          }
        } catch {
          // Fallback to original URL
        }
      }

      const finalParts = [];
      for (const partUrl of item.video_parts) {
        if (settings?.r2_enabled && isR2Configured(settings) && isImageUrl(partUrl)) {
          try {
            const mirroredPart = await mirrorUrlToR2(settings, partUrl, 'thumbnails');
            finalParts.push(mirroredPart ? mirroredPart.publicUrl : partUrl);
            continue;
          } catch {
            // Fallback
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

    if (toInsert.length > 0) {
      await sbFetch('automation_queue', {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
        body: JSON.stringify(toInsert),
      });
    }

    await sbFetch(`automation_sources?id=eq.${source.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: 'active',
        last_checked_at: new Date().toISOString(),
        new_videos_found: toInsert.length,
      }),
    });

    await addLog(
      'SCRAPER',
      toInsert.length > 0 ? 'success' : 'info',
      `[${triggerType}] [${source.name} | ${originLabel}] (${result.strategy}) Scraped ${result.scraped} posts — ${toInsert.length} new content, ${skipped} duplicates skipped.`
    );
  } catch (err) {
    await sbFetch(`automation_sources?id=eq.${source.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'error', last_checked_at: new Date().toISOString() }),
    });
    await addLog('SCRAPER', 'error', `[${source.name}] Scrape failed: ${err.message}`);
  }
}

async function uploadItem(item, settings) {
  const destSiteBase = (settings.dest_site_url || SITE_BASE_URL).trim().replace(/\/+$/, '');
  try {
    // Re-check fresh queue state to prevent concurrent worker double-uploads
    const [fresh] = await sbFetch(
      `automation_queue?id=eq.${item.id}&select=upload_status,destination_video_id,destination_url&limit=1`
    );
    if (fresh && fresh.upload_status === 'uploaded' && fresh.destination_video_id) {
      return;
    }

    const cleanTitle = cleanScrapedTitle(item.title, item.source_post_url);
    const finalTitle = cleanTitle || 'Official Collection';

    // Check destination website videos table for an existing matching title + thumbnail
    let existingDestId = null;
    try {
      const existingMatches = await destSbFetch(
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
      await sbFetch(`automation_queue?id=eq.${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          destination_video_id: existingDestId,
          destination_url: destinationUrl,
          upload_status: 'uploaded',
          link_status: settings.auto_link ? 'ready' : 'pending',
          error_message: null,
          updated_at: new Date().toISOString(),
        }),
      });
      await addLog('UPLOADER', 'info', `Linked existing website video for "${item.title}" -> ${destinationUrl}`);
      return;
    }

    const slug = `${slugify(cleanTitle) || 'video'}-${Math.random().toString(36).substring(2, 7)}`;

    const isTelegramInbox =
      (item.source_post_url || '').startsWith('https://t.me/inbox/') ||
      (item.category || '').trim().toLowerCase() === 'telegram';
    let targetCategory = (item.category || '').trim() || (isTelegramInbox ? 'Telegram' : 'New Collasion');
    if (isTelegramInbox || targetCategory.toLowerCase() === 'telegram') {
      try {
        const destCategories = await destSbFetch(settings, 'categories?select=name,slug');
        const matched = (destCategories || []).find(
          (c) =>
            (c.slug || '').trim().toLowerCase() === 'telegram' ||
            (c.name || '').trim().toLowerCase() === 'telegram'
        );
        if (matched?.name) {
          targetCategory = matched.name;
        }
      } catch {
        // Keep 'Telegram' if destination categories table is absent or unreachable
      }
    }

    const [created] = await destSbFetch(settings, 'videos', {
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

    const parts = Array.isArray(item.video_parts) ? item.video_parts : [];
    if (parts.length > 0) {
      await destSbFetch(settings, 'sub_videos', {
        method: 'POST',
        body: JSON.stringify(
          parts.map((url, idx) => ({
            video_id: created.id,
            title: `Part ${idx + 1}`,
            video_url: url,
            video_type: isDirectVideo(url) ? 'direct' : 'embed',
            thumbnail_url: isImageUrl(url) ? url : null,
            sort_order: idx,
          }))
        ),
      });
    }

    const destinationUrl = `${destSiteBase}/v/${created.id}`;
    await sbFetch(`automation_queue?id=eq.${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        destination_video_id: created.id,
        destination_url: destinationUrl,
        upload_status: 'uploaded',
        link_status: settings.auto_link ? 'ready' : 'pending',
        error_message: null,
        updated_at: new Date().toISOString(),
      }),
    });
    try {
      await sbFetch('scraped_history?on_conflict=source_post_url', {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify({ source_post_url: item.source_post_url }),
      });
    } catch (histErr) {
      const histMsg = histErr?.message || String(histErr);
      if (!histMsg.includes('409') && !histMsg.includes('23505')) {
        await addLog('UPLOADER', 'warn', `Non-fatal scraped_history warning for "${item.title}": ${histMsg}`);
      }
    }
    await addLog('UPLOADER', 'success', `Uploaded "${item.title}" (${parts.length} parts) -> ${destinationUrl}`);
  } catch (err) {
    await sbFetch(`automation_queue?id=eq.${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        upload_status: 'failed',
        error_message: err.message,
        updated_at: new Date().toISOString(),
      }),
    });
    await addLog('UPLOADER', 'error', `Upload failed for "${item.title}": ${err.message}`);
  }
}

async function postToTelegram(item, settings) {
  // Check if another queue row with same source_post_url already posted to Telegram
  if (item.source_post_url) {
    try {
      const dupPosted = await sbFetch(
        `automation_queue?source_post_url=eq.${encodeURIComponent(item.source_post_url)}&telegram_status=eq.posted&select=id,telegram_message_id&limit=1`
      );
      if (dupPosted && dupPosted.length > 0 && dupPosted[0].id !== item.id) {
        await sbFetch(`automation_queue?id=eq.${item.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            telegram_status: 'posted',
            telegram_message_id: dupPosted[0].telegram_message_id || null,
            updated_at: new Date().toISOString(),
          }),
        });
        return;
      }
    } catch {
      // Proceed to atomic claim
    }
  }

  // Atomic compare-and-swap claim on telegram_message_id so concurrent workers never double-post
  const claimToken = `claiming:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  const claimed = await sbFetch(
    `automation_queue?id=eq.${item.id}&telegram_status=eq.pending&telegram_message_id=is.null`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        telegram_message_id: claimToken,
        updated_at: new Date().toISOString(),
      }),
    }
  );
  if (!claimed || claimed.length === 0) {
    return;
  }

  const botToken = (settings.telegram_bot_token || process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (settings.telegram_chat_id || process.env.TELEGRAM_CHAT_ID || '@dekhbinaki').trim();
  if (!botToken) {
    await sbFetch(`automation_queue?id=eq.${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ telegram_message_id: null }),
    });
    await addLog('TELEGRAM', 'warn', 'Skipped Telegram post: Bot Token not configured.');
    return;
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
      const res = await fetchWithRetry(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.ok) {
        const msgId = String(data.result?.message_id ?? '');
        await sbFetch(`automation_queue?id=eq.${item.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            telegram_status: 'posted',
            telegram_message_id: msgId,
            error_message: null,
            updated_at: new Date().toISOString(),
          }),
        });
        await addLog('TELEGRAM', 'success', `Posted to ${chatId} (msg_id=${msgId}): ${item.destination_url}`);
        return;
      }
      if (res.status === 429 && data.parameters?.retry_after) {
        const waitSec = data.parameters.retry_after + 1;
        await addLog('TELEGRAM', 'warn', `Rate limited (429), sleeping ${waitSec}s...`);
        await new Promise((r) => setTimeout(r, waitSec * 1000));
        continue;
      }
      await sbFetch(`automation_queue?id=eq.${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          telegram_status: 'failed',
          telegram_message_id: null,
          error_message: data.description || `HTTP ${res.status}`,
          updated_at: new Date().toISOString(),
        }),
      });
      await addLog('TELEGRAM', 'error', `Telegram failed: ${data.description || res.status}`);
      return;
    }
  } catch (err) {
    const errMsg = err?.message || String(err);
    // Release claim so transient network timeouts can be retried cleanly on the next cycle
    try {
      await sbFetch(`automation_queue?id=eq.${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          telegram_message_id: null,
          error_message: errMsg,
          updated_at: new Date().toISOString(),
        }),
      });
    } catch {
      // Ignore cleanup failure
    }
    await addLog('TELEGRAM', 'warn', `Telegram network/timeout error for "${item.title}" (will retry): ${errMsg}`);
  }
}

async function main() {
  const [settings] = await sbFetch('automation_settings?id=eq.1&limit=1');
  if (!settings) {
    throw new Error('automation_settings row (id=1) missing.');
  }

  const scanInterval = Math.max(Number(settings.scan_interval_minutes) || 60, 5);

  if (!settings.master_auto_mode && !IS_MANUAL_DISPATCH && !SKIP_SCRAPE) {
    await addLog('SCHEDULER', 'info', `${scanInterval}-min auto-scan skipped (Master Auto Mode is OFF).`);
    return;
  }

  const autoUploadEnabled = Boolean(settings.auto_upload ?? settings.auto_uploader_enabled);

  let skipScrape = SKIP_SCRAPE;
  if (!skipScrape && !IS_MANUAL_DISPATCH && !DUE_SCRAPE && settings.last_auto_scan_at) {
    const lastMs = new Date(settings.last_auto_scan_at).getTime();
    if (!Number.isNaN(lastMs)) {
      const elapsedMinutes = (Date.now() - lastMs) / 60000;
      const minElapsed = Math.max(0, scanInterval - 1);
      if (elapsedMinutes < minElapsed) {
        skipScrape = true;
        console.log(
          `[SCHEDULER] Skipping scrape (${elapsedMinutes.toFixed(1)}/${scanInterval} min elapsed); checking pending uploads/links/telegram...`
        );
      }
    }
  }

  const triggerLabel = IS_MANUAL_DISPATCH ? 'Manual' : `Auto (${scanInterval}-min)`;
  if (!skipScrape) {
    await addLog('SCHEDULER', 'info', `Running ${scanInterval}-min auto-scan pipeline (${triggerLabel})...`);

    await sbFetch('automation_settings?id=eq.1', {
      method: 'PATCH',
      body: JSON.stringify({ last_auto_scan_at: new Date().toISOString() }),
    });

    if (settings.auto_scrape) {
      const sources = await sbFetch('automation_sources?auto_scan=eq.true&order=created_at.asc');
      for (const src of sources) {
        try {
          await scrapeSource(src, settings.skip_duplicates, triggerLabel, settings);
        } catch (srcErr) {
          await addLog('SCRAPER', 'warn', `[${src.name}] Source scan warning: ${srcErr?.message || srcErr}`);
        }
      }
    }
  }

  if (autoUploadEnabled) {
    const pendingUploads = await sbFetch('automation_queue?upload_status=eq.pending&order=created_at.asc');
    for (const item of pendingUploads) {
      try {
        await uploadItem(item, settings);
      } catch (upErr) {
        await addLog('UPLOADER', 'warn', `Upload warning for "${item.title}": ${upErr?.message || upErr}`);
      }
    }
  }

  if (settings.auto_link) {
    const pendingLinks = await sbFetch(
      'automation_queue?upload_status=eq.uploaded&link_status=eq.pending&order=created_at.asc'
    );
    for (const item of pendingLinks) {
      try {
        await sbFetch(`automation_queue?id=eq.${item.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ link_status: 'ready', updated_at: new Date().toISOString() }),
        });
      } catch (lnkErr) {
        await addLog('UPLOADER', 'warn', `Link ready warning for "${item.title}": ${lnkErr?.message || lnkErr}`);
      }
    }
  }

  if (settings.auto_telegram) {
    const pendingTg = await sbFetch(
      'automation_queue?upload_status=eq.uploaded&link_status=eq.ready&telegram_status=eq.pending&order=created_at.asc'
    );
    const delayMs = Math.max(Number(settings.telegram_delay_seconds) || 3.5, 1) * 1000;
    for (let i = 0; i < pendingTg.length; i++) {
      try {
        await postToTelegram(pendingTg[i], settings);
      } catch (tgItemErr) {
        await addLog(
          'TELEGRAM',
          'warn',
          `Skipped/deferred Telegram item "${pendingTg[i]?.title || pendingTg[i]?.id}": ${tgItemErr?.message || tgItemErr}`
        );
      }
      if (i < pendingTg.length - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  if (!skipScrape) {
    await sbFetch('automation_settings?id=eq.1', {
      method: 'PATCH',
      body: JSON.stringify({ last_auto_scan_at: new Date().toISOString() }),
    });
    await addLog('SCHEDULER', 'success', `${scanInterval}-min auto-scan pipeline complete.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
