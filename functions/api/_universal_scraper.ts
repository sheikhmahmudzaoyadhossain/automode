export const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

export interface ScrapedPostCandidate {
  source_post_url: string;
  title: string;
  thumbnail_url: string;
  video_parts: string[];
}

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

export function isImageUrl(url: string): boolean {
  const clean = url.trim().toLowerCase().split('?')[0].split('#')[0];
  return /\.(jpg|jpeg|png|webp|gif|avif|bmp)$/i.test(clean);
}

function isDirectVideo(url: string): boolean {
  const clean = url.trim().toLowerCase().split('?')[0].split('#')[0].replace(/\/+$/, '');
  return /\.(mp4|m3u8|webm|mov|mkv|avi)$/i.test(clean);
}

function isAdUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return AD_DOMAINS.some((d) => lower.includes(d));
}

function isBadImage(url: string): boolean {
  const lower = url.toLowerCase();
  if (lower.startsWith('data:') || lower.endsWith('.svg')) return true;
  if (isAdUrl(lower)) return true;
  return /logo|avatar|icon|favicon|1x1|pixel|tracker|spacer|badge|emoji|spinner|loading|clean-frames|clean-thumbnails|video-search-samples|_frame\d+\.|_clean\d+\./i.test(
    lower
  );
}

function resolveUrl(raw: string, base: string): string {
  try {
    const clean = raw.replace(/&amp;/g, '&').trim();
    if (!clean || clean.startsWith('javascript:') || clean.startsWith('#')) return '';
    return new URL(clean, base).href;
  } catch {
    return '';
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x27;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function cleanScrapedTitle(
  rawTitle: string,
  sourceUrl = '',
  sourceName = ''
): string {
  let title = decodeHtmlEntities(rawTitle || '').normalize('NFKC');
  if (!title) return 'DN - Official';

  // 1. Replace external site/brand names (including normalized Unicode variants) with DN Official
  title = title
    .replace(/\bsociety\s*[\|\-–—•:]*\s*official\b/gi, 'DN Official')
    .replace(/\bunic\s*society\b/gi, 'DN Official')
    .replace(/\bunicsociety\d*\b/gi, 'DN Official')
    .replace(/\bspicymms(?:\.com)?\b/gi, 'DN Official');

  // 2. Strip URLs, @handles, and generic trailing SEO suffixes
  title = title
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\bt\.me\/\S+/gi, ' ')
    .replace(/(?:^|\s)@[a-z0-9_]{3,}/gi, ' ')
    .replace(
      /\s*[-–—|•»:]\s*(?:Watch\s*(?:&|and)?\s*Download|Watch\s+Online|Free\s+Download|Download\s+Now|Free\s+Porn|Full\s+Video|HD\s+Video)\b.*$/i,
      ''
    );

  // 3. Strip trailing separator + site brand/domain token
  const brandTokens: string[] = [];
  if (sourceUrl) {
    try {
      const host = new URL(sourceUrl).hostname.replace(/^www\./i, '');
      const mainPart = host.split('.')[0];
      if (mainPart && mainPart.length >= 3) brandTokens.push(mainPart);
    } catch {
      // Ignore invalid URL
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

  // 4. Smart shortening for overly long titles (> 72 chars)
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

  // 5. Fallback to DN - Official if empty, noisy, or unusable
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

function isolateMainContent(html: string): string {
  let scope = html;
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (mainMatch?.[1]) scope = mainMatch[1];
  else if (articleMatch?.[1]) scope = articleMatch[1];

  // Strip sidebars, footers, navs, and related sections so sidebar trailers/thumbs aren't mixed in
  scope = scope
    .replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ');

  const relatedIdx = scope.search(
    /<(?:div|section)[^>]+(?:id|class)=["'][^"']*related[^"']*["']/i
  );
  if (relatedIdx > 200) {
    scope = scope.slice(0, relatedIdx);
  }
  return scope;
}

export function extractVideosFromFragment(html: string, baseUrl: string): string[] {
  const found = new Map<string, string>();
  const add = (raw: string) => {
    const resolved = resolveUrl(raw, baseUrl);
    if (!resolved || isAdUrl(resolved)) return;
    const lower = resolved.toLowerCase();
    const dedupKey = lower.split('?')[0].split('#')[0];
    if (isDirectVideo(lower) || VIDEO_HOSTS.some((h) => lower.includes(h))) {
      const key = isDirectVideo(lower) ? dedupKey : resolved;
      if (!found.has(key)) found.set(key, resolved);
    }
  };

  for (const m of html.matchAll(/<(?:video|source)[^>]+(?:src|data-src)=["']([^"']{6,})["']/gi)) {
    add(m[1]);
  }
  for (const m of html.matchAll(/<iframe[^>]+(?:src|data-src)=["']([^"']{8,})["']/gi)) {
    const resolved = resolveUrl(m[1], baseUrl);
    if (resolved && !isAdUrl(resolved) && !found.has(resolved)) {
      found.set(resolved, resolved);
    }
  }
  for (const m of html.matchAll(/(https?:\/\/www\.blogger\.com\/video\.g\?token=[^\s"'<>\\]+)/gi)) {
    add(m[1]);
  }
  for (const m of html.matchAll(/"(?:contentUrl|embedUrl)"\s*:\s*"([^"]+)"/gi)) {
    add(m[1]);
  }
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

export function extractImagesFromFragment(
  html: string,
  baseUrl: string,
  excludeThumb = ''
): string[] {
  const found = new Set<string>();
  const add = (raw: string) => {
    const resolved = resolveUrl(raw, baseUrl);
    if (!resolved || isBadImage(resolved)) return;
    if (excludeThumb && resolved === excludeThumb) return;
    found.add(resolved);
  };

  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const dataSrc =
      tag.match(/\b(?:data-src|data-lazy-src|data-original)=["']([^"']+)["']/i)?.[1] || '';
    const srcset = tag.match(/\bsrcset=["']([^"']+)["']/i)?.[1] || '';
    const src = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1] || '';

    let bestSrc = dataSrc || src;
    if (srcset) {
      const candidates = srcset
        .split(',')
        .map((s) => s.trim().split(/\s+/)[0])
        .filter(Boolean);
      if (candidates.length > 0) bestSrc = candidates[candidates.length - 1];
    }
    if (bestSrc) add(bestSrc);
  }
  return Array.from(found);
}

export function extractPostMedia(
  postHtml: string,
  postUrl: string,
  fallbackTitle = '',
  fallbackThumb = '',
  preferFallbackTitle = false
): ScrapedPostCandidate | null {
  const ogTitle = postHtml.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
  )?.[1];
  const h1Title = postHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '');
  const docTitle = postHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const chosenRaw =
    preferFallbackTitle && fallbackTitle.trim()
      ? fallbackTitle
      : h1Title?.trim() || ogTitle || docTitle || fallbackTitle || 'Untitled';
  const title = cleanScrapedTitle(chosenRaw, postUrl);

  const ogImg = postHtml.match(
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i
  )?.[1];
  const twImg = postHtml.match(
    /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i
  )?.[1];
  const posterImg = postHtml.match(/<video[^>]+poster=["']([^"']+)["']/i)?.[1];

  const mainFragment = isolateMainContent(postHtml);
  let videos = extractVideosFromFragment(mainFragment, postUrl);
  if (videos.length === 0) {
    videos = extractVideosFromFragment(postHtml, postUrl);
  }
  const rawThumb =
    resolveUrl(ogImg || twImg || posterImg || fallbackThumb, postUrl) || '';
  const contentImages = extractImagesFromFragment(mainFragment, postUrl, rawThumb).filter(
    (img) => !/\/thumbnails\/|_thumb_\d+\./i.test(img)
  );

  const thumbnail_url =
    rawThumb && !isBadImage(rawThumb) ? rawThumb : contentImages[0] || '';

  // Require at least one actual playable video/embed URL (never queue category/static images alone)
  if (videos.length === 0) {
    return null;
  }

  const allParts = Array.from(new Set([...videos, ...contentImages]));
  return {
    source_post_url: postUrl,
    title,
    thumbnail_url,
    video_parts: allParts,
  };
}

export function normalizeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    u.hash = '';
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.origin.toLowerCase()}${pathname}${u.search}`;
  } catch {
    return rawUrl.trim().replace(/\/+$/, '');
  }
}

export interface SubrequestCounter {
  count: number;
  limit: number;
}

export async function scrapeUniversalSource(
  sourceUrl: string,
  existingUrls: Set<string>,
  maxNewPosts = 2,
  counter: SubrequestCounter = { count: 0, limit: 20 }
): Promise<{
  scraped: number;
  skipped: number;
  candidates: ScrapedPostCandidate[];
  has_more_scrape: boolean;
  remaining_scrape_estimate: number;
  strategy: string;
}> {
  const normalizedExisting = new Set<string>();
  for (const u of existingUrls) {
    normalizedExisting.add(normalizeUrl(u));
  }

  const parsedSource = new URL(sourceUrl);
  const origin = parsedSource.origin;

  counter.count++;
  const homeRes = await fetch(sourceUrl, { headers: BROWSER_HEADERS });
  if (!homeRes.ok) {
    throw new Error(`Website returned HTTP ${homeRes.status} for ${sourceUrl}`);
  }
  const homeHtml = await homeRes.text();
  const isBlogspotHost = parsedSource.hostname.toLowerCase().includes('blogspot.');
  const isBloggerMeta = /<meta[^>]+name=["']generator["'][^>]+content=["'][^"']*blogger/i.test(
    homeHtml
  );

  // 1. Blogger / Blogspot (paginate start-index with max-results=150)
  if ((isBlogspotHost || isBloggerMeta) && counter.count < counter.limit) {
    try {
      const candidates: ScrapedPostCandidate[] = [];
      let skipped = 0;
      let remainingNew = 0;
      let totalScraped = 0;
      const pageSize = 150;

      for (let startIndex = 1; startIndex <= 1501 && counter.count < counter.limit; startIndex += pageSize) {
        counter.count++;
        const feedRes = await fetch(
          `${origin}/feeds/posts/default?alt=json&max-results=${pageSize}&start-index=${startIndex}`,
          { headers: { ...BROWSER_HEADERS, Accept: 'application/json' } }
        );
        if (!feedRes.ok) break;
        const raw = await feedRes.text();
        if (raw.trimStart().startsWith('<')) break;
        const json = JSON.parse(raw) as {
          feed?: {
            entry?: Array<{
              title?: { $t?: string };
              content?: { $t?: string };
              summary?: { $t?: string };
              media$thumbnail?: { url?: string };
              link?: Array<{ rel?: string; href?: string }>;
            }>;
          };
        };
        const entries = json.feed?.entry || [];
        if (entries.length === 0) break;
        totalScraped += entries.length;

        for (const entry of entries) {
          const postUrl = entry.link?.find((l) => l.rel === 'alternate')?.href || '';
          if (!postUrl) continue;
          if (normalizedExisting.has(normalizeUrl(postUrl))) {
            skipped++;
            continue;
          }
          if (candidates.length >= maxNewPosts || counter.count >= counter.limit) {
            remainingNew++;
            continue;
          }
          const bodyHtml = entry.content?.$t || entry.summary?.$t || '';
          const videos = extractVideosFromFragment(bodyHtml, postUrl);
          const thumb =
            extractImagesFromFragment(bodyHtml, postUrl)[0] ||
            entry.media$thumbnail?.url ||
            '';
          const imgs = extractImagesFromFragment(bodyHtml, postUrl, thumb);
          const title = decodeHtmlEntities(entry.title?.$t || 'Untitled Video');
          const parts = Array.from(new Set([...videos, ...imgs]));
          if (parts.length > 0 && (videos.length > 0 || thumb)) {
            candidates.push({
              source_post_url: postUrl,
              title,
              thumbnail_url: thumb,
              video_parts: parts,
            });
          }
        }
        if (entries.length < pageSize) break;
      }

      if (totalScraped > 0) {
        return {
          scraped: totalScraped,
          skipped,
          candidates,
          has_more_scrape: remainingNew > 0,
          remaining_scrape_estimate: remainingNew,
          strategy: 'blogger-json',
        };
      }
    } catch {
      // Silently fall through to WordPress / RSS / HTML crawler
    }
  }

  // Helper to visit new post URLs and extract deep media (with optional inline content fast-path)
  const visitPostUrls = async (
    items: Array<{
      url: string;
      title?: string;
      thumb?: string;
      contentHtml?: string;
      preferTitle?: boolean;
    }>,
    strategy: string
  ) => {
    const candidates: ScrapedPostCandidate[] = [];
    let skipped = 0;
    let remainingNew = 0;

    for (const item of items) {
      if (normalizedExisting.has(normalizeUrl(item.url))) {
        skipped++;
        continue;
      }

      if (candidates.length >= maxNewPosts || counter.count >= counter.limit) {
        remainingNew++;
        continue;
      }

      // Fast-path: extract directly from inline WP content.rendered if it already has video URLs (0 subrequests!)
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

      if (counter.count >= counter.limit) {
        remainingNew++;
        continue;
      }

      try {
        counter.count++;
        const pRes = await fetch(item.url, {
          headers: { ...BROWSER_HEADERS, Referer: origin },
        });
        if (!pRes.ok) continue;
        const pHtml = await pRes.text();
        const extracted = extractPostMedia(
          pHtml,
          item.url,
          item.title,
          item.thumb,
          Boolean(item.preferTitle)
        );
        if (extracted) {
          candidates.push(extracted);
        }
      } catch {
        // Skip unreachable post
      }
    }

    return {
      scraped: items.length,
      skipped,
      candidates,
      has_more_scrape: remainingNew > 0,
      remaining_scrape_estimate: remainingNew,
      strategy,
    };
  };

  // 2. WordPress REST API
  if (counter.count < counter.limit) {
    try {
      counter.count++;
      const wpRes = await fetch(`${origin}/wp-json/wp/v2/posts?per_page=25&_embed`, {
        headers: { ...BROWSER_HEADERS, Accept: 'application/json', Referer: origin },
      });
    if (wpRes.ok) {
      const raw = await wpRes.text();
      if (!raw.trimStart().startsWith('<')) {
        const posts = JSON.parse(raw) as Array<{
          link?: string;
          title?: { rendered?: string };
          content?: { rendered?: string };
          _embedded?: { 'wp:featuredmedia'?: Array<{ source_url?: string }> };
        }>;
        if (Array.isArray(posts) && posts.length > 0) {
          const items = posts
            .filter((p) => Boolean(p.link))
            .map((p) => ({
              url: p.link!,
              title: p.title?.rendered,
              thumb: p._embedded?.['wp:featuredmedia']?.[0]?.source_url,
              contentHtml: p.content?.rendered,
              preferTitle: true,
            }));
          return await visitPostUrls(items, 'wordpress-api');
        }
      }
    }
  } catch {
    // Fall through to RSS / HTML
  }
  }

  // 3. RSS / Atom Feed
  if (counter.count < counter.limit) {
  try {
    const rssHref =
      homeHtml.match(
        /<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]+href=["']([^"']+)["']/i
      )?.[1] || `${origin}/feed/`;
    const rssUrl = resolveUrl(rssHref, origin);
    if (rssUrl) {
      counter.count++;
      const rssRes = await fetch(rssUrl, { headers: BROWSER_HEADERS });
      if (rssRes.ok) {
        const xml = await rssRes.text();
        if (/<(?:rss|feed|channel)\b/i.test(xml)) {
          const items: Array<{ url: string; title?: string }> = [];
          for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
            const block = m[1];
            const link = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1]?.trim();
            const title = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();
            if (link && /^https?:/i.test(link)) {
              items.push({ url: link, title });
            }
          }
          if (items.length > 0) {
            return await visitPostUrls(items, 'rss-feed');
          }
        }
      }
    }
  } catch {
    // Fall through to Universal HTML Crawler
  }
  }

  // 4. Universal 2-Step HTML Crawler
  const discoveredUrls = new Map<string, { url: string; thumb?: string }>();
  for (const m of homeHtml.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]{0,800}?)<\/a>/gi)) {
    const href = m[1];
    const inner = m[2];
    const resolved = resolveUrl(href, sourceUrl);
    if (!resolved) continue;
    try {
      const u = new URL(resolved);
      if (u.origin !== origin) continue;
      if (u.pathname === '/' || u.pathname === '') continue;
      if (u.search.includes('actors=') || u.search.includes('tag=')) continue;
      if (/\/(?:category|categories|tag|tags|page|wp-login|admin|contact|privacy|terms|dmca|top-rated|most-popular|latest-updates|rss)\b/i.test(u.pathname)) {
        continue;
      }
      const hasImgOrVid = /<(?:img|video|source)\b/i.test(inner);
      const looksLikeVideoSlug = /\/(?:video|watch|post|mms|clip|v)\b|[a-z0-9]+-[a-z0-9-]+/i.test(u.pathname);
      if (!hasImgOrVid && !looksLikeVideoSlug) continue;

      const cardThumb = extractImagesFromFragment(inner, sourceUrl)[0];
      if (!discoveredUrls.has(resolved)) {
        discoveredUrls.set(resolved, { url: resolved, thumb: cardThumb });
      }
    } catch {
      // Ignore invalid URL
    }
  }

  if (discoveredUrls.size > 0) {
    return await visitPostUrls(Array.from(discoveredUrls.values()), 'html-crawler');
  }

  // Single-page fallback if the URL itself is a direct video/media page
  const single = extractPostMedia(homeHtml, sourceUrl);
  if (single) {
    if (normalizedExisting.has(normalizeUrl(single.source_post_url))) {
      return {
        scraped: 1,
        skipped: 1,
        candidates: [],
        has_more_scrape: false,
        remaining_scrape_estimate: 0,
        strategy: 'single-page',
      };
    }
    return {
      scraped: 1,
      skipped: 0,
      candidates: [single],
      has_more_scrape: false,
      remaining_scrape_estimate: 0,
      strategy: 'single-page',
    };
  }

  return {
    scraped: 0,
    skipped: 0,
    candidates: [],
    has_more_scrape: false,
    remaining_scrape_estimate: 0,
    strategy: 'none',
  };
}
