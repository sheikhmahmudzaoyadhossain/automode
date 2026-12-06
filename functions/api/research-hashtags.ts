import { jsonResponse, requireAuth, type Env } from './_shared';

const SPAM_TAGS = new Set([
  '#follow4follow',
  '#like4like',
  '#f4f',
  '#l4l',
  '#followme',
  '#followback',
  '#spam',
  '#sub4sub',
  '#gainpost',
]);

const BENGALI_POOL = [
  '#BanglaReels',
  '#BanglaViral',
  '#BanglaStatus',
  '#BanglaTrending',
  '#BangladeshReels',
  '#KolkataReels',
  '#BanglaShorts',
  '#DeshiVibes',
  '#BanglaAesthetic',
  '#BanglaStyle',
];

const ENGLISH_POOL = [
  '#ReelsViral',
  '#TrendingReels',
  '#ExplorePage',
  '#ReelsDaily',
  '#ViralShorts',
  '#ForYou',
  '#FYP',
  '#AestheticReels',
  '#DailyVibes',
  '#GlamReels',
];

const IG_EXTRA_POOL = [
  '#InstaReels',
  '#ReelsInstagram',
  '#ExploreMore',
  '#IGReels',
];

const FB_EXTRA_POOL = [
  '#FacebookReels',
  '#FBReels',
  '#ReelsVideo',
  '#WatchNow',
];

function sanitizeTag(raw: string): string | null {
  const cleaned = raw.replace(/[^\p{L}\p{N}_]/gu, '').trim();
  if (cleaned.length < 2 || cleaned.length > 32) return null;
  const tag = `#${cleaned}`;
  if (SPAM_TAGS.has(tag.toLowerCase())) return null;
  return tag;
}

async function fetchLiveSuggestions(query: string): Promise<string[]> {
  try {
    const url = `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(
      `${query} reels hashtags`
    )}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = (await res.json()) as unknown[];
    const list = Array.isArray(data?.[1]) ? (data[1] as string[]) : [];
    const tags: string[] = [];
    for (const phrase of list.slice(0, 6)) {
      for (const word of String(phrase).split(/\s+/)) {
        if (word.length >= 3 && !['reels', 'hashtags', 'hashtag', 'viral'].includes(word.toLowerCase())) {
          const t = sanitizeTag(word);
          if (t) tags.push(t);
        }
      }
    }
    return tags;
  } catch {
    return [];
  }
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const ok = await requireAuth(context.request, context.env);
    if (!ok) return jsonResponse({ error: 'Unauthorized' }, 401);

    const body = (await context.request.json()) as {
      hookText?: string;
      seedKeywords?: string;
      count?: number;
      platform?: 'facebook' | 'instagram';
    };

    const hookText = (body.hookText || 'Daily Trending Reel').trim();
    const seedKeywords = (body.seedKeywords || '').trim();
    const count = Math.min(10, Math.max(1, Number(body.count) || 5));
    const platform = body.platform === 'instagram' ? 'instagram' : 'facebook';

    const hasBengali = /[\u0980-\u09FF]/.test(`${hookText} ${seedKeywords}`);
    const seedTags = seedKeywords
      .split(/[,\s]+/)
      .map((s) => sanitizeTag(s))
      .filter((t): t is string => Boolean(t));

    const hookWords = hookText
      .split(/[\s,.\-!?:;|]+/)
      .filter((w) => w.length >= 3)
      .slice(0, 4)
      .map((w) => sanitizeTag(w))
      .filter((t): t is string => Boolean(t));

    const liveTags = await fetchLiveSuggestions(
      seedKeywords || hookText.slice(0, 40)
    );

    const platformPool = platform === 'instagram' ? IG_EXTRA_POOL : FB_EXTRA_POOL;
    const basePool = hasBengali
      ? [...BENGALI_POOL, ...ENGLISH_POOL]
      : [...ENGLISH_POOL, ...BENGALI_POOL.slice(0, 3)];

    const candidates = [
      ...seedTags,
      ...liveTags,
      ...hookWords,
      ...platformPool,
      ...basePool,
    ];

    const seen = new Set<string>();
    const selected: string[] = [];
    for (const tag of candidates) {
      const low = tag.toLowerCase();
      if (seen.has(low) || SPAM_TAGS.has(low)) continue;
      seen.add(low);
      selected.push(tag);
      if (selected.length >= count) break;
    }

    const captionPreview = `${hookText}\n\n${selected.join(' ')}`;
    return jsonResponse({
      ok: true,
      hashtags: selected,
      captionPreview,
      source: liveTags.length > 0 ? 'live+curated' : 'curated',
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : String(err) },
      500
    );
  }
};
