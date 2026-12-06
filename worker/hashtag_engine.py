"""
Viral Hashtag Research & Auto-Append Engine for AutoMode (Facebook & Instagram Reels)
Analyzes hook_text / topic / language (Bengali, English, or mixed), fetches live trend
suggestions when online, combines with curated trending Reels pools + anti-repetition
rotation, filters spammy tags, and appends 4-6 high-relevance tags cleanly.
"""
import json
import random
import re
import urllib.parse
import urllib.request
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parent
HISTORY_FILE = WORKER_DIR / ".hashtag_history.json"

SPAM_TAGS = {
    "#follow4follow",
    "#like4like",
    "#f4f",
    "#l4l",
    "#followme",
    "#followback",
    "#spam",
    "#sub4sub",
    "#gainpost",
    "#teamfollowback",
    "#followforfollow",
}

STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "your", "have", "just",
    "watch", "full", "video", "clip", "clips", "here", "click", "link", "now",
    "reels", "reel", "shorts", "viral", "trending", "hashtag", "hashtags",
}

BENGALI_POOL = [
    "#BanglaReels",
    "#BanglaViral",
    "#BanglaTrending",
    "#BangladeshReels",
    "#BanglaStatus",
    "#KolkataReels",
    "#BanglaShorts",
    "#DeshiVibes",
    "#BanglaAesthetic",
    "#BanglaStyle",
    "#BanglaVideo",
    "#BanglaLook",
]

ENGLISH_POOL = [
    "#ReelsViral",
    "#TrendingReels",
    "#ExplorePage",
    "#ReelsDaily",
    "#ViralShorts",
    "#ForYou",
    "#FYP",
    "#AestheticReels",
    "#DailyVibes",
    "#GlamReels",
    "#StyleReels",
    "#TrendingNow",
]

PLATFORM_POOLS = {
    "instagram": ["#InstaReels", "#ReelsInstagram", "#ExploreMore", "#IGReels"],
    "facebook": ["#FacebookReels", "#FBReels", "#ReelsVideo", "#WatchNow"],
}


def detect_language(text: str) -> str:
    has_bn = bool(re.search(r"[\u0980-\u09FF]", text or ""))
    has_en = bool(re.search(r"[A-Za-z]", text or ""))
    if has_bn and has_en:
        return "mixed"
    if has_bn:
        return "bengali"
    return "english"


def _sanitize_tag(raw: str) -> str | None:
    cleaned = re.sub(r"[^\w]", "", (raw or "").strip(), flags=re.UNICODE)
    if len(cleaned) < 2 or len(cleaned) > 32:
        return None
    if cleaned.isdigit():
        return None
    tag = f"#{cleaned}"
    if tag.lower() in SPAM_TAGS:
        return None
    return tag


def _load_recent_sets() -> list[list[str]]:
    if not HISTORY_FILE.exists():
        return []
    try:
        data = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_recent_set(tags: list[str]) -> None:
    try:
        recent = _load_recent_sets()
        recent.append([t.lower() for t in tags])
        HISTORY_FILE.write_text(
            json.dumps(recent[-12:], ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass


def _fetch_live_suggestions(query: str) -> list[str]:
    if not query.strip():
        return []
    try:
        q = urllib.parse.quote(f"{query.strip()[:50]} reels hashtags")
        url = f"https://suggestqueries.google.com/complete/search?client=firefox&q={q}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=3) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="ignore"))
        phrases = payload[1] if isinstance(payload, list) and len(payload) > 1 else []
        tags: list[str] = []
        for phrase in phrases[:6]:
            for word in str(phrase).split():
                if word.lower() in STOPWORDS or len(word) < 3:
                    continue
                t = _sanitize_tag(word)
                if t:
                    tags.append(t)
        return tags
    except Exception:
        return []


def research_hashtags(
    hook_text: str,
    platform: str = "facebook",
    count: int = 5,
    seed_keywords: str = "",
) -> tuple[list[str], str]:
    """Return (selected_hashtags, source_label) with anti-repetition rotation."""
    count = max(1, min(10, int(count or 5)))
    lang = detect_language(f"{hook_text} {seed_keywords}")

    seed_tags: list[str] = []
    for part in re.split(r"[,\s]+", (seed_keywords or "").strip()):
        t = _sanitize_tag(part)
        if t:
            seed_tags.append(t)

    hook_tags: list[str] = []
    for word in re.split(r"[\s,.\-!?:;|/#]+", (hook_text or "").strip()):
        if len(word) < 3 or word.lower() in STOPWORDS:
            continue
        t = _sanitize_tag(word)
        if t:
            hook_tags.append(t)
        if len(hook_tags) >= 3:
            break

    live_tags = _fetch_live_suggestions(seed_keywords or hook_text)
    plat_tags = list(PLATFORM_POOLS.get(platform.lower(), PLATFORM_POOLS["facebook"]))

    if lang == "bengali":
        curated = list(BENGALI_POOL) + list(ENGLISH_POOL[:5])
    elif lang == "mixed":
        curated = list(BENGALI_POOL[:6]) + list(ENGLISH_POOL[:6])
    else:
        curated = list(ENGLISH_POOL) + list(BENGALI_POOL[:3])

    # Rotate curated + platform pools slightly to avoid identical consecutive sets
    recent_sets = _load_recent_sets()
    last_set = set(recent_sets[-1]) if recent_sets else set()
    random.shuffle(plat_tags)
    random.shuffle(curated)

    # Prefer tags not used in the immediately preceding post
    ordered_pool = seed_tags + live_tags + hook_tags + plat_tags + curated
    fresh_first = [t for t in ordered_pool if t.lower() not in last_set]
    fallback_rest = [t for t in ordered_pool if t.lower() in last_set]

    seen: set[str] = set()
    selected: list[str] = []
    for tag in fresh_first + fallback_rest:
        low = tag.lower()
        if low in seen or low in SPAM_TAGS:
            continue
        seen.add(low)
        selected.append(tag)
        if len(selected) >= count:
            break

    _save_recent_set(selected)
    source = "live+curated" if live_tags else "curated"
    return selected, source


def append_hashtags_to_caption(
    caption: str,
    hook_text: str,
    platform: str = "facebook",
    count: int = 5,
    seed_keywords: str = "",
    enabled: bool = True,
) -> tuple[str, list[str], str]:
    """Append researched hashtags to caption if enabled, avoiding duplicates."""
    base_caption = (caption or "").strip()
    if not enabled:
        return base_caption, [], "disabled"

    existing_low = {m.lower() for m in re.findall(r"#[^\s#]+", base_caption)}
    tags, source = research_hashtags(
        hook_text=hook_text,
        platform=platform,
        count=count,
        seed_keywords=seed_keywords,
    )
    new_tags = [t for t in tags if t.lower() not in existing_low]
    if not new_tags:
        return base_caption, tags, source

    joined = " ".join(new_tags)
    updated = f"{base_caption}\n\n{joined}".strip() if base_caption else joined
    return updated, new_tags, source
