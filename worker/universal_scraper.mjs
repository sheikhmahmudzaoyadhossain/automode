export const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const AD_DOMAINS = [
  'a-ads.com',
  'acceptable.a-ads.com',
  'doubleclick.net',
  'googlesyndication.com',
  'adservice.google',
  'juicyads.com',
  'exoclick.com',
  'trafficjunky',
  'popads.net',
  'adsterra',
  'chaturbate',
  'stripchat',
  'bongacams',
  'livejasmin',
  'facebook.com/plugins',
  'platform.twitter.com',
];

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

export function isImageUrl(url) {
  const clean = url.trim().toLowerCase().split('?')[0].split('#')[0];
  return /\.(jpg|jpeg|png|webp|gif|avif|bmp)$/i.test(clean);
}

function isDirectVideo(url) {
  const clean = url.trim().toLowerCase().split('?')[0].split('#')[0].replace(/\/+$/, '');
  return /\.(mp4|m3u8|webm|mov|mkv|avi)$/i.test(clean);
}

function isAdUrl(url) {
  const lower = url.toLowerCase();
  return AD_DOMAINS.some((d) => lower.includes(d));
}

function isBadImage(url) {
  const lower = url.toLowerCase();
  if (lower.startsWith('data:') || lower.endsWith('.svg')) return true;
  if (isAdUrl(lower)) return true;
  return /logo|avatar|icon|favicon|1x1|pixel|tracker|spacer|badge|emoji|spinner|loading|clean-frames|clean-thumbnails|video-search-samples|_frame\d+\.|_clean\d+\./i.test(lower);
}

function resolveUrl(raw, base) {
  try {
    const clean = String(raw || '').replace(/&amp;/g, '&').trim();
    if (!clean || clean.startsWith('javascript:') || clean.startsWith('#')) return '';
    return new URL(clean, base).href;
  } catch {
    return '';
  }
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x27;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function cleanScrapedTitle(rawTitle, sourceUrl = '', sourceName = '') {
  let title = decodeHtmlEntities(rawTitle || '').normalize('NFKC');
  if (!title) return 'DN - Official';

  // Replace external site/brand names (including normalized Unicode variants) with DN Official
  title = title
    .replace(/\bsociety\s*[\|\-–—•:]*\s*official\b/gi, 'DN Official')
    .replace(/\bunic\s*society\b/gi, 'DN Official')
    .replace(/\bunicsociety\d*\b/gi, 'DN Official')
    .replace(/\bspicymms(?:\.com)?\b/gi, 'DN Official');

  // Strip URLs, @handles, and generic trailing SEO suffixes
  title = title
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\bt\.me\/\S+/gi, ' ')
    .replace(/(?:^|\s)@[a-z0-9_]{3,}/gi, ' ')
    .replace(
      /\s*[-–—|•»:]\s*(?:Watch\s*(?:&|and)?\s*Download|Watch\s+Online|Free\s+Download|Download\s+Now|Free\s+Porn|Full\s+Video|HD\s+Video)\b.*$/i,
      ''
    );

  const brandTokens = [];
  if (sourceUrl) {
    try {
      const host = new URL(sourceUrl).hostname.replace(/^www\./i, '');
      const mainPart = host.split('.')[0];
      if (mainPart && mainPart.length >= 3) brandTokens.push(mainPart);
    } catch {
      // Ignore
    }
  }
  if (sourceName && sourceName.trim().length >= 3) {
    brandTokens.push(sourceName.trim());
  }

  for (const token of brandTokens) {
    const re = new RegExp(
      `\\s*[-–—|•»:]\\s*[^-–—|•»:\\n]{0,60}\\b${escapeRegExp(token)}\\b[^-–—|•»:\\n]{0,30}$`,
      'i'
    );
    title = title.replace(re, '');
  }

  title = title
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—|•»:.,]+|[\s\-–—|•»:.,]+$/g, '')
    .trim();

  // Smart shortening for overly long titles (> 72 chars)
  if (title.length > 72) {
    const firstClause = title.split(/\s*[|—–\n]\s*/)[0]?.trim() || '';
    if (firstClause.length >= 18 && firstClause.length <= 72) {
      title = firstClause;
    } else {
      const cut = title.slice(0, 72);
      const lastSpace = cut.lastIndexOf(' ');
      title = (lastSpace >= 28 ? cut.slice(0, lastSpace) : cut).replace(/[\s\-–—|•»:.,]+$/g, '').trim();
    }
  }

  // Fallback to DN - Official if empty, purely punctuation/emojis, or generic noise
  const alphaCount = (title.match(/[\p{L}\p{N}]/gu) || []).length;
  const lower = title.toLowerCase();
  if (
    alphaCount < 3 ||
    /^(?:untitled|official\s*collection|video|post|blog[\s\-_]*post\d*|telegram\s*upload|video\s*part\s*[\d\-]+)$/i.test(
      lower
    )
  ) {
    return 'DN - Official';
  }

  return title;
}

function isolateMainContent(html) {
  let scope = html;
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (mainMatch?.[1]) scope = mainMatch[1];
  else if (articleMatch?.[1]) scope = articleMatch[1];

  scope = scope
    .replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ');

  const relatedIdx = scope.search(/<(?:div|section)[^>]+(?:id|class)=["'][^"']*related[^"']*["']/i);
  if (relatedIdx > 200) scope = scope.slice(0, relatedIdx);
  return scope;
}

export function extractVideosFromFragment(html, baseUrl) {
  const found = new Map();
  const add = (raw) => {
    const resolved = resolveUrl(raw, baseUrl);
    if (!resolved || isAdUrl(resolved)) return;
    const lower = resolved.toLowerCase();
    const dedupKey = lower.split('?')[0].split('#')[0];
    if (isDirectVideo(lower) || VIDEO_HOSTS.some((h) => lower.includes(h))) {
      const key = isDirectVideo(lower) ? dedupKey : resolved;
      if (!found.has(key)) found.set(key, resolved);
    }
  };
  for (const m of html.matchAll(/<(?:video|source)[^>]+(?:src|data-src)=["']([^"']{6,})["']/gi)) add(m[1]);
  for (const m of html.matchAll(/<iframe[^>]+(?:src|data-src)=["']([^"']{8,})["']/gi)) {
    const resolved = resolveUrl(m[1], baseUrl);
    if (resolved && !isAdUrl(resolved) && !found.has(resolved)) found.set(resolved, resolved);
  }
  for (const m of html.matchAll(/(https?:\/\/www\.blogger\.com\/video\.g\?token=[^\s"'<>\\]+)/gi)) add(m[1]);
  for (const m of html.matchAll(/"(?:contentUrl|embedUrl)"\s*:\s*"([^"]+)"/gi)) add(m[1]);
  for (const m of html.matchAll(/<a[^>]+href=["']([^"']+\.(?:mp4|m3u8|webm)(?:\/)?(?:\?[^"']*)?)["']/gi)) {
    if (!/trailer/i.test(m[1])) add(m[1]);
  }
  for (const m of html.matchAll(/(https?:\/\/[^\s"'<>\\]+\.(?:mp4|m3u8|webm)(?:\/)?(?:\?[^\s"'<>\\]*)?)/gi)) {
    if (!/trailer|preview/i.test(m[1])) add(m[1]);
  }
  for (const m of html.matchAll(/(?:video_url|video_alt_url|file|src)\s*[:=]\s*["'](https?:\/\/[^"']+\.(?:mp4|m3u8|webm)[^"']*)["']/gi)) {
    if (!/trailer|preview/i.test(m[1])) add(m[1]);
  }
  return Array.from(found.values());
}

export function extractImagesFromFragment(html, baseUrl, excludeThumb = '') {
  const found = new Set();
  const add = (raw) => {
    const resolved = resolveUrl(raw, baseUrl);
    if (!resolved || isBadImage(resolved)) return;
    if (excludeThumb && resolved === excludeThumb) return;
    found.add(resolved);
  };
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const dataSrc = tag.match(/\b(?:data-src|data-lazy-src|data-original)=["']([^"']+)["']/i)?.[1] || '';
    const srcset = tag.match(/\bsrcset=["']([^"']+)["']/i)?.[1] || '';
    const src = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1] || '';
    let bestSrc = dataSrc || src;
    if (srcset) {
      const candidates = srcset.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
      if (candidates.length > 0) bestSrc = candidates[candidates.length - 1];
    }
    if (bestSrc) add(bestSrc);
  }
  return Array.from(found);
}

async function fetchWithTimeoutRetry(url, init = {}, attempts = 3, timeoutMs = 20000) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const signal = init.signal || (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined);
      return await fetch(url, { ...init, ...(signal ? { signal } : {}) });
    } catch (err) {
      lastErr = err;
      if (i === attempts) throw err;
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
  throw lastErr;
}

export function normalizeUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    u.hash = '';
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.origin.toLowerCase()}${pathname}${u.search}`;
  } catch {
    return String(rawUrl || '').trim().replace(/\/+$/, '');
  }
}

export function extractPostMedia(
  postHtml,
  postUrl,
  fallbackTitle = '',
  fallbackThumb = '',
  preferFallbackTitle = false
) {
  const ogTitle = postHtml.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
  const h1Title = postHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '');
  const docTitle = postHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const chosenRaw =
    preferFallbackTitle && fallbackTitle.trim()
      ? fallbackTitle
      : h1Title?.trim() || ogTitle || docTitle || fallbackTitle || 'Untitled';
  const title = cleanScrapedTitle(chosenRaw, postUrl);

  const ogImg = postHtml.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
  const twImg = postHtml.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
  const posterImg = postHtml.match(/<video[^>]+poster=["']([^"']+)["']/i)?.[1];

  const mainFragment = isolateMainContent(postHtml);
  let videos = extractVideosFromFragment(mainFragment, postUrl);
  if (videos.length === 0) videos = extractVideosFromFragment(postHtml, postUrl);
  const rawThumb = resolveUrl(ogImg || twImg || posterImg || fallbackThumb, postUrl) || '';
  const contentImages = extractImagesFromFragment(mainFragment, postUrl, rawThumb).filter(
    (img) => !/\/thumbnails\/|_thumb_\d+\./i.test(img)
  );
  const thumbnail_url = rawThumb && !isBadImage(rawThumb) ? rawThumb : contentImages[0] || '';
  if (videos.length === 0) return null;
  const allParts = Array.from(new Set([...videos, ...contentImages]));
  return { source_post_url: postUrl, title, thumbnail_url, video_parts: allParts };
}

export async function scrapeUniversalSource(sourceUrl, existingUrls, maxNewPosts = 250) {
  const parsedSource = new URL(sourceUrl);
  const origin = parsedSource.origin;
  const normalizedExisting = new Set();
  for (const u of existingUrls || []) {
    normalizedExisting.add(String(u).trim());
    normalizedExisting.add(normalizeUrl(u));
  }
  const isSeen = (u) => normalizedExisting.has(String(u).trim()) || normalizedExisting.has(normalizeUrl(u));

  const homeRes = await fetchWithTimeoutRetry(sourceUrl, { headers: BROWSER_HEADERS });
  if (!homeRes.ok) throw new Error(`Website returned HTTP ${homeRes.status} for ${sourceUrl}`);
  const homeHtml = await homeRes.text();
  const isBlogspotHost = parsedSource.hostname.toLowerCase().includes('blogspot.');
  const isBloggerMeta = /<meta[^>]+name=["']generator["'][^>]+content=["'][^"']*blogger/i.test(homeHtml);

  if (isBlogspotHost || isBloggerMeta) {
    try {
      const candidates = [];
      let skipped = 0;
      let totalScraped = 0;
      const pageSize = 50;
      for (let startIndex = 1; startIndex <= 501; startIndex += pageSize) {
        const feedRes = await fetchWithTimeoutRetry(
          `${origin}/feeds/posts/default?alt=json&max-results=${pageSize}&start-index=${startIndex}`,
          { headers: { ...BROWSER_HEADERS, Accept: 'application/json' } }
        );
        if (!feedRes.ok) break;
        const raw = await feedRes.text();
        if (raw.trimStart().startsWith('<')) break;
        const json = JSON.parse(raw);
        const entries = json.feed?.entry || [];
        if (entries.length === 0) break;
        totalScraped += entries.length;
        for (const entry of entries) {
          const postUrl = entry.link?.find((l) => l.rel === 'alternate')?.href || '';
          if (!postUrl) continue;
          if (isSeen(postUrl)) { skipped++; continue; }
          const bodyHtml = entry.content?.$t || entry.summary?.$t || '';
          const videos = extractVideosFromFragment(bodyHtml, postUrl);
          const imgs = extractImagesFromFragment(bodyHtml, postUrl);
          const thumb = imgs[0] || entry.media$thumbnail?.url || '';
          const title = cleanScrapedTitle(decodeHtmlEntities(entry.title?.$t || ''), postUrl);
          const parts = Array.from(new Set([...videos, ...imgs]));
          if (parts.length > 0 && (videos.length > 0 || thumb)) {
            candidates.push({ source_post_url: postUrl, title, thumbnail_url: thumb, video_parts: parts });
            if (candidates.length >= maxNewPosts) break;
          }
        }
        if (entries.length < pageSize || candidates.length >= maxNewPosts) break;
      }
      if (totalScraped > 0) {
        return { scraped: totalScraped, skipped, candidates, strategy: 'blogger-json' };
      }
    } catch {
      // Fall through
    }
  }

  const visitPostUrls = async (items, strategy) => {
    const candidates = [];
    let skipped = 0;
    const toVisit = [];
    for (const item of items) {
      if (isSeen(item.url)) { skipped++; continue; }
      toVisit.push(item);
      if (toVisit.length >= maxNewPosts) break;
    }
    for (const item of toVisit) {
      if (item.contentHtml) {
        const inlineMedia = extractPostMedia(
          item.contentHtml,
          item.url,
          item.title,
          item.thumb,
          Boolean(item.preferTitle)
        );
        if (inlineMedia && inlineMedia.video_parts.some((p) => !isImageUrl(p))) {
          candidates.push(inlineMedia);
          continue;
        }
      }
      try {
        const pRes = await fetchWithTimeoutRetry(item.url, { headers: { ...BROWSER_HEADERS, Referer: origin } });
        if (!pRes.ok) continue;
        const pHtml = await pRes.text();
        const extracted = extractPostMedia(
          pHtml,
          item.url,
          item.title,
          item.thumb,
          Boolean(item.preferTitle)
        );
        if (extracted) candidates.push(extracted);
      } catch {
        // Skip unreachable post
      }
    }
    return { scraped: items.length, skipped, candidates, strategy };
  };

  try {
    const wpItems = [];
    for (let wpPage = 1; wpPage <= 10; wpPage++) {
      const wpRes = await fetchWithTimeoutRetry(
        `${origin}/wp-json/wp/v2/posts?per_page=50&page=${wpPage}&_embed`,
        { headers: { ...BROWSER_HEADERS, Accept: 'application/json', Referer: origin } }
      );
      if (!wpRes.ok) break;
      const raw = await wpRes.text();
      if (raw.trimStart().startsWith('<')) break;
      const posts = JSON.parse(raw);
      if (!Array.isArray(posts) || posts.length === 0) break;
      for (const p of posts) {
        if (!p.link) continue;
        wpItems.push({
          url: p.link,
          title: p.title?.rendered,
          thumb: p._embedded?.['wp:featuredmedia']?.[0]?.source_url,
          contentHtml: p.content?.rendered,
          preferTitle: true,
        });
      }
      if (posts.length < 50) break;
    }
    if (wpItems.length > 0) {
      return await visitPostUrls(wpItems, 'wordpress-api');
    }
  } catch {
    // Fall through
  }

  try {
    const rssHref =
      homeHtml.match(/<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]+href=["']([^"']+)["']/i)?.[1] ||
      `${origin}/feed/`;
    const rssUrl = resolveUrl(rssHref, origin);
    if (rssUrl) {
      const rssRes = await fetchWithTimeoutRetry(rssUrl, { headers: BROWSER_HEADERS });
      if (rssRes.ok) {
        const xml = await rssRes.text();
        if (/<(?:rss|feed|channel)\b/i.test(xml)) {
          const items = [];
          for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
            const block = m[1];
            const link = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1]?.trim();
            const title = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();
            if (link && /^https?:/i.test(link)) items.push({ url: link, title });
          }
          if (items.length > 0) return await visitPostUrls(items, 'rss-feed');
        }
      }
    }
  } catch {
    // Fall through
  }

  // Discover "All Videos" / listing pages + follow pagination up to 15 pages
  const discoveredUrls = new Map();
  const visitedListings = new Set();
  const listingQueue = [sourceUrl];

  const extractListingLinksAndPosts = (html, baseUrl) => {
    const nextPages = [];
    const relNext = html.match(/<link[^>]+rel=["']next["'][^>]+href=["']([^"']+)["']/i)?.[1];
    if (relNext) {
      const rNext = resolveUrl(relNext, baseUrl);
      if (rNext && rNext.startsWith(origin)) nextPages.push(rNext);
    }

    for (const m of html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]{0,800}?)<\/a>/gi)) {
      const href = m[1];
      const inner = m[2];
      const resolved = resolveUrl(href, baseUrl);
      if (!resolved) continue;
      try {
        const u = new URL(resolved);
        if (u.origin !== origin || u.pathname === '/' || u.pathname === '') continue;
        const innerText = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

        // Detect All Videos / Pagination listing links
        if (
          /^(?:all\s*videos?|videos?|latest\s*videos?|next|older|»|›|page\s*\d+)$/i.test(innerText) ||
          /\/(?:all-videos|videos|latest-videos)(?:\/page\/\d+)?\/?$/i.test(u.pathname) ||
          /[?&](?:page|paged)=\d+/i.test(u.search) ||
          /\/page\/\d+\/?$/i.test(u.pathname)
        ) {
          if (!visitedListings.has(resolved) && !listingQueue.includes(resolved)) {
            nextPages.push(resolved);
          }
          if (/\/(?:all-videos|videos|page)\b|[?&](?:page|paged)=/i.test(resolved)) continue;
        }

        if (u.search.includes('actors=') || u.search.includes('tag=')) continue;
        if (/\/(?:category|categories|tag|tags|page|wp-login|admin|contact|privacy|terms|dmca|top-rated|most-popular|latest-updates|rss)\b/i.test(u.pathname)) continue;
        const hasImgOrVid = /<(?:img|video|source)\b/i.test(inner);
        const looksLikeVideoSlug = /\/(?:video|watch|post|mms|clip|v)\b|[a-z0-9]+-[a-z0-9-]+/i.test(u.pathname);
        if (!hasImgOrVid && !looksLikeVideoSlug) continue;
        const cardThumb = extractImagesFromFragment(inner, baseUrl)[0];
        if (!discoveredUrls.has(resolved)) discoveredUrls.set(resolved, { url: resolved, thumb: cardThumb });
      } catch {
        // Ignore
      }
    }
    return nextPages;
  };

  while (listingQueue.length > 0 && visitedListings.size < 15) {
    const listUrl = listingQueue.shift();
    if (!listUrl || visitedListings.has(listUrl)) continue;
    visitedListings.add(listUrl);
    try {
      const html =
        listUrl === sourceUrl
          ? homeHtml
          : await (async () => {
              const r = await fetchWithTimeoutRetry(listUrl, { headers: { ...BROWSER_HEADERS, Referer: origin } });
              return r.ok ? await r.text() : '';
            })();
      if (!html) continue;
      const morePages = extractListingLinksAndPosts(html, listUrl);
      for (const np of morePages) {
        if (!visitedListings.has(np) && !listingQueue.includes(np) && listingQueue.length + visitedListings.size < 20) {
          listingQueue.push(np);
        }
      }
    } catch {
      // Skip unreachable listing page
    }
  }

  if (discoveredUrls.size > 0) {
    return await visitPostUrls(Array.from(discoveredUrls.values()), 'html-crawler');
  }

  const single = extractPostMedia(homeHtml, sourceUrl);
  if (single) {
    if (isSeen(single.source_post_url)) {
      return { scraped: 1, skipped: 1, candidates: [], strategy: 'single-page' };
    }
    return { scraped: 1, skipped: 0, candidates: [single], strategy: 'single-page' };
  }

  return { scraped: 0, skipped: 0, candidates: [], strategy: 'none' };
}
