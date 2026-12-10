"""
Automated Facebook Reels Publisher (Playwright Persistent Profile — Zero Meta API)
Workflow per run:
  1. Read settings from AutoMode Supabase (fb_reels_enabled, fb_reels_source, fb_page_url).
  2. Pick the next unposted SFW image (from assets/safe_photos/ or automation_queue safe thumbnails),
     skipping any source_key already recorded in fb_reels_history.
  3. Render a 1080x1920 9s MP4 Reel via reel_maker.create_reel().
  4. Launch Playwright with ./fb_session, open Facebook Reels Composer, upload .mp4,
     paste SEO caption + hashtags (NO external URL in caption), and publish.
  5. Post the First Comment containing https://dekhbi-naki.pages.dev (or /v/:id).
  6. Log to fb_reels_history + automation_logs and clean up temp .mp4.

Run:
  python worker/fb_reels_worker.py            # Respects fb_reels_enabled
  python worker/fb_reels_worker.py --force    # Run even if toggle is OFF
  python worker/fb_reels_worker.py --dry-run  # Render 1 sample Reel locally without publishing
"""
import asyncio
import json
import os
import random
import re
import secrets
import string
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from collect_safe_photos import collect_safe_photos, load_manifest
from hashtag_engine import append_hashtags_to_caption
from reel_maker import BASE_DIR, SAFE_PHOTOS_DIR, create_reel, is_safe_content
from sync_safe_photos import sync_safe_photos

SESSION_DIR = BASE_DIR / "fb_session"
ENV_FILE = BASE_DIR / ".env"


def load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    for k in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SITE_BASE_URL", "BRIDGE_BASE_URL"):
        if os.environ.get(k):
            env[k] = os.environ[k]
    return env


ENV = load_env()
SUPABASE_URL = ENV.get("SUPABASE_URL", "").rstrip("/")
SERVICE_KEY = ENV.get("SUPABASE_SERVICE_ROLE_KEY", "")
SITE_BASE_URL = ENV.get("SITE_BASE_URL", "https://dekhbi-naki.pages.dev").rstrip("/")
BRIDGE_BASE_URL = ENV.get("BRIDGE_BASE_URL", "https://automode-7be.pages.dev").rstrip("/")


def sb_fetch(path: str, method: str = "GET", body: dict | list | None = None, prefer: str = "return=representation"):
    if not SUPABASE_URL or not SERVICE_KEY:
        raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env")
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        f"{SUPABASE_URL}/rest/v1/{path}",
        data=data,
        method=method,
        headers={
            "apikey": SERVICE_KEY,
            "Authorization": f"Bearer {SERVICE_KEY}",
            "Content-Type": "application/json",
            "Prefer": prefer,
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else None


def upsert_reel_history(payload: dict) -> None:
    """Upsert into fb_reels_history on source_key so retries never throw 409 Conflict."""
    prefer = "resolution=merge-duplicates,return=representation"
    try:
        sb_fetch("fb_reels_history?on_conflict=source_key", "POST", payload, prefer=prefer)
    except urllib.error.HTTPError:
        fallback = dict(payload)
        for col in ("comment_posted", "comment_pinned", "comments_locked"):
            fallback.pop(col, None)
        sb_fetch("fb_reels_history?on_conflict=source_key", "POST", fallback, prefer=prefer)


def add_log(stage: str, level: str, message: str):
    print(f"[{stage}] [{level.upper()}] {message}", flush=True)
    try:
        sb_fetch("automation_logs", "POST", {"stage": stage, "level": level, "message": message})
    except Exception:
        pass


def create_safe_short_link(target_url: str, bridge_base_url: str = BRIDGE_BASE_URL) -> str:
    """Create a Safe-Bridge /go/<code> link in Supabase and optionally wrap with is.gd."""
    alphabet = string.ascii_letters + string.digits
    code = None
    for _ in range(4):
        candidate_code = "".join(secrets.choice(alphabet) for _ in range(6))
        try:
            sb_fetch("short_links", "POST", {"code": candidate_code, "target_url": target_url})
            code = candidate_code
            break
        except urllib.error.HTTPError as exc:
            if exc.code == 409:
                continue
            raise

    if not code:
        raise RuntimeError("Failed to generate a unique short_links code.")

    bridge_url = f"{bridge_base_url.rstrip('/')}/go/{code}"
    try:
        api_url = f"https://is.gd/create.php?format=simple&url={urllib.parse.quote(bridge_url, safe='')}"
        req = urllib.request.Request(api_url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            shortened = resp.read().decode("utf-8").strip()
            if shortened.startswith("https://is.gd/") or shortened.startswith("http://is.gd/"):
                add_log("SCHEDULER", "info", f"Shortened bridge link: {bridge_url} -> {shortened}")
                return shortened
    except Exception as exc:
        add_log("SCHEDULER", "warn", f"is.gd wrap skipped (using bridge URL): {exc}")

    return bridge_url


SAFE_PHOTOS_ROOT_DIR = BASE_DIR / "safe_photos"
_PAIR_RE = re.compile(
    r"^(?P<base>.+?)(?:\s*[-–—_]\s*(?:ভার্সন|version)\s*(?P<ver1>[12])|[_\-\s]+v(?P<ver2>[12]))$",
    re.IGNORECASE,
)


def _parse_pair_info(path: Path) -> tuple[str, int] | None:
    m = _PAIR_RE.match(path.stem.strip())
    if not m:
        return None
    base = re.sub(r"\s+", " ", m.group("base").strip()).lower()
    ver = int(m.group("ver1") or m.group("ver2"))
    return base, ver


def _find_unposted_safe_photo(posted_keys: set[str]) -> dict | None:
    SAFE_PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    exts = {".jpg", ".jpeg", ".png", ".webp"}
    manifest = load_manifest()

    all_files: list[Path] = []
    for folder in (SAFE_PHOTOS_ROOT_DIR, SAFE_PHOTOS_DIR):
        if folder.exists():
            all_files.extend(
                sorted(
                    [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in exts],
                    key=lambda p: p.name.lower(),
                )
            )

    # 1. Prioritize paired transformation photos (v1 + v2 -> single Reel)
    pairs: dict[tuple[Path, str], dict[int, Path]] = {}
    paired_paths: set[Path] = set()
    for p in all_files:
        info = _parse_pair_info(p)
        if not info:
            continue
        base, ver = info
        pairs.setdefault((p.parent, base), {})[ver] = p

    for (_parent, base), versions in pairs.items():
        if 1 in versions and 2 in versions:
            p1, p2 = versions[1], versions[2]
            paired_paths.update((p1, p2))
            key = f"safe_pair:{base}"
            if key in posted_keys:
                continue
            if not is_safe_content(p1.stem) or not is_safe_content(p2.stem):
                continue
            dest_url = (manifest.get(p1.name) or manifest.get(p2.name) or {}).get("destination_url") or SITE_BASE_URL
            return {
                "source_key": key,
                "local_image_path": str(p1),
                "image_paths": [str(p1), str(p2)],
                "cleanup_image": False,
                "comment_url": dest_url,
                "image_url": f"{p1.name} + {p2.name}",
            }

    # 2. Fallback to unpaired single-photo files
    for p in all_files:
        if p in paired_paths:
            continue
        key = f"safe_photo:{p.name}"
        if key in posted_keys or not is_safe_content(p.stem):
            continue
        dest_url = (manifest.get(p.name) or {}).get("destination_url") or SITE_BASE_URL
        return {
            "source_key": key,
            "local_image_path": str(p),
            "image_paths": [str(p)],
            "cleanup_image": False,
            "comment_url": dest_url,
            "image_url": p.name,
        }
    return None


def pick_next_image(source_mode: str, posted_keys: set[str]) -> dict | None:
    """Return {source_key, local_image_path, cleanup_image, comment_url, image_url}."""
    if source_mode == "safe_photos":
        try:
            sync_stats = sync_safe_photos()
            if any(sync_stats.values()):
                print(f"[FB_REELS] [2/6] Two-way safe_photos sync: {sync_stats}", flush=True)
        except Exception as sync_exc:
            print(f"[FB_REELS] [2/6] safe_photos sync skipped: {sync_exc}", flush=True)

        picked = _find_unposted_safe_photo(posted_keys)
        if not picked:
            try:
                added = collect_safe_photos(limit=10)
                if added:
                    add_log("SCHEDULER", "info", f"Auto-refilled {len(added)} HD safe photos into assets/safe_photos/.")
                    picked = _find_unposted_safe_photo(posted_keys)
            except Exception as exc:
                add_log("SCHEDULER", "warn", f"Safe photo auto-refill warning: {exc}")
        return picked

    if source_mode == "fb_collected_r2":
        rows = sb_fetch(
            "fb_collected_photos?used_in_reel=eq.false&order=created_at.asc&limit=20"
        )
        for row in rows or []:
            key = f"fb_r2:{row['id']}"
            if key in posted_keys:
                continue
            r2_url = row.get("r2_url") or ""
            if not r2_url:
                continue
            tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False)
            tmp.close()
            req = urllib.request.Request(r2_url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=20) as r:
                Path(tmp.name).write_bytes(r.read())
            return {
                "source_key": key,
                "local_image_path": tmp.name,
                "cleanup_image": True,
                "comment_url": SITE_BASE_URL,
                "image_url": r2_url,
                "fb_photo_id": row["id"],
            }
        return None

    # website_thumbs mode: pull uploaded items from automation_queue with SFW filter
    rows = sb_fetch(
        "automation_queue?upload_status=eq.uploaded&order=created_at.desc&limit=50"
    )
    for row in rows or []:
        key = f"queue:{row['id']}"
        if key in posted_keys:
            continue
        title = row.get("title") or ""
        thumb = row.get("thumbnail_url") or ""
        if not thumb or not is_safe_content(title):
            continue
        tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False)
        tmp.close()
        req = urllib.request.Request(thumb, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=20) as r:
            Path(tmp.name).write_bytes(r.read())
        return {
            "source_key": key,
            "local_image_path": tmp.name,
            "cleanup_image": True,
            "comment_url": row.get("destination_url") or SITE_BASE_URL,
            "image_url": thumb,
        }
    return None


async def _human_delay(min_s: float = 0.5, max_s: float = 1.0):
    await asyncio.sleep(random.uniform(min_s, max_s))


async def _first_visible(root, selectors: list[str], timeout_ms: int = 3500, use_last: bool = False):
    """Return the first visible locator matching any selector in order, or None."""
    for sel in selectors:
        try:
            loc = root.locator(sel)
            target = loc.last if use_last else loc.first
            if await target.is_visible(timeout=timeout_ms):
                return target
        except Exception:
            continue
    return None


async def _post_first_comment(page, target_url: str) -> bool:
    """Open comment drawer if needed, post Safe-Bridge link, and confirm it appears in DOM."""
    comment_selectors = [
        'div[role="textbox"][contenteditable="true"][aria-label*="Comment as" i]',
        'div[role="textbox"][contenteditable="true"][aria-label*="comment" i]',
        'div[role="textbox"][contenteditable="true"][aria-label*="Write a comment" i]',
        'div[role="textbox"][contenteditable="true"]',
    ]
    comment_box = await _first_visible(page, comment_selectors, timeout_ms=4000)
    if not comment_box:
        comment_icon = await _first_visible(
            page,
            [
                'div[role="button"][aria-label*="Comment" i]',
                'div[role="button"][aria-label*="কমেন্ট"]',
                'span:has-text("Comment")',
            ],
            timeout_ms=4500,
        )
        if comment_icon:
            await comment_icon.click()
            await _human_delay(1.8, 2.8)
            comment_box = await _first_visible(page, comment_selectors, timeout_ms=6000)

    if not comment_box:
        add_log("SCHEDULER", "warn", "comment_posted: skipped (comment input box not found).")
        return False

    await comment_box.click()
    await _human_delay(0.6, 1.1)
    await comment_box.type("🔥 ফুল ভিডিও লিংক 👇 ", delay=25)
    await comment_box.type(target_url, delay=20)
    await _human_delay(0.7, 1.2)
    await comment_box.press("Enter")
    await asyncio.sleep(4)

    confirmed = False
    try:
        confirmed = await page.locator(f'div[role="article"]:has-text("{target_url}")').first.is_visible(timeout=3000)
        if not confirmed:
            body_txt = await page.locator("body").inner_text(timeout=1500)
            confirmed = target_url in body_txt
    except Exception:
        pass

    if confirmed:
        add_log("SCHEDULER", "success", f"comment_posted: confirmed in DOM ({target_url})")
    else:
        add_log("SCHEDULER", "warn", f"comment_posted: submitted but not confirmed in DOM ({target_url})")
    return confirmed


async def _pin_first_comment(page, target_url: str) -> bool:
    """Hover the Page's comment, open its More options (...) menu, and click Pin comment."""
    comment_container_selectors = [
        f'div[role="article"]:has-text("{target_url}")',
        'div[role="article"]:has-text("ফুল ভিডিওটি দেখার জন্য")',
        f'li:has-text("{target_url}")',
    ]
    comment_node = await _first_visible(page, comment_container_selectors, timeout_ms=5000, use_last=True)
    if comment_node:
        try:
            await comment_node.scroll_into_view_if_needed()
            await comment_node.hover()
            await asyncio.sleep(0.4)
        except Exception:
            pass

    search_root = comment_node or page
    more_selectors = [
        '[aria-label*="Edit or delete" i]',
        '[aria-label*="Actions for this comment" i]',
        '[aria-label*="More options" i]',
        '[aria-label*="Comment options" i]',
        '[aria-label*="More" i]',
    ]
    more_btn = await _first_visible(search_root, more_selectors, timeout_ms=3500, use_last=True)
    if not more_btn and comment_node:
        more_btn = await _first_visible(page, more_selectors, timeout_ms=3000, use_last=True)
    if not more_btn:
        add_log("SCHEDULER", "warn", "comment_pinned: skipped (comment '...' menu button not found).")
        return False

    try:
        await more_btn.click(timeout=3000)
    except Exception:
        await more_btn.click(force=True, timeout=3000)
    await _human_delay(1.0, 1.8)

    pin_selectors = [
        'div[role="menuitem"]:has-text("Pin comment")',
        'div[role="menuitem"]:has-text("Pin")',
        'span:has-text("Pin comment")',
        'div[role="button"]:has-text("Pin comment")',
    ]
    pin_item = await _first_visible(page, pin_selectors, timeout_ms=4000)
    if not pin_item:
        await page.keyboard.press("Escape")
        add_log("SCHEDULER", "warn", "comment_pinned: skipped ('Pin comment' option not found).")
        return False

    await pin_item.click()
    await _human_delay(1.2, 2.0)

    confirm_pin = await _first_visible(
        page,
        ['div[role="dialog"] div[role="button"]:has-text("Pin")', 'div[role="dialog"] button:has-text("Pin")'],
        timeout_ms=2000,
    )
    if confirm_pin:
        await confirm_pin.click()
        await _human_delay(1.2, 2.0)

    add_log("SCHEDULER", "success", "FB First Comment pinned: first comment pinned at top.")
    return True


async def _lock_reel_comments(page) -> bool:
    """Open Reel More options (...) -> Who can comment -> Profiles and Pages you mention -> Done/Save."""
    try:
        await page.keyboard.press("Escape")
        await _human_delay(0.5, 0.9)
    except Exception:
        pass

    reel_more_selectors = [
        'div[role="button"][aria-label="Actions for this post"]',
        'div[role="button"][aria-label*="More options for this reel" i]',
        'div[role="button"][aria-label="More options"]',
        'div[role="button"][aria-label*="More" i]',
    ]
    reel_more_btn = await _first_visible(page, reel_more_selectors, timeout_ms=4500)
    if not reel_more_btn:
        add_log("SCHEDULER", "warn", "comments_locked: skipped (Reel '...' menu button not found).")
        return False

    await reel_more_btn.click()
    await _human_delay(1.0, 1.8)

    who_selectors = [
        'div[role="menuitem"]:has-text("Who can comment on your post?")',
        'div[role="menuitem"]:has-text("Who can comment on this reel?")',
        'div[role="menuitem"]:has-text("Who can comment")',
        'span:has-text("Who can comment")',
    ]
    who_item = await _first_visible(page, who_selectors, timeout_ms=4500)
    if not who_item:
        await page.keyboard.press("Escape")
        add_log("SCHEDULER", "warn", "comments_locked: skipped ('Who can comment' menu item not found).")
        return False

    await who_item.click()
    await _human_delay(1.2, 2.0)

    option_selectors = [
        'div[role="dialog"] div[role="radio"]:has-text("Profiles and Pages you mention")',
        'div[role="dialog"] label:has-text("Profiles and Pages you mention")',
        'div[role="dialog"] span:has-text("Profiles and Pages you mention")',
        'div[role="radio"]:has-text("Profiles and Pages you mention")',
    ]
    mention_option = await _first_visible(page, option_selectors, timeout_ms=5000)
    if not mention_option:
        await page.keyboard.press("Escape")
        add_log("SCHEDULER", "warn", "comments_locked: skipped ('Profiles and Pages you mention' option not found).")
        return False

    await mention_option.click()
    await _human_delay(0.8, 1.5)

    done_selectors = [
        'div[role="dialog"] div[role="button"]:has-text("Done")',
        'div[role="dialog"] div[role="button"]:has-text("Save")',
        'div[role="dialog"] button:has-text("Done")',
        'div[role="dialog"] button:has-text("Save")',
    ]
    done_btn = await _first_visible(page, done_selectors, timeout_ms=4000)
    if not done_btn:
        add_log("SCHEDULER", "warn", "comments_locked: skipped (Done/Save button not found).")
        return False

    await done_btn.click()
    await _human_delay(1.5, 2.5)
    add_log("SCHEDULER", "success", "comments_locked: set to 'Profiles and Pages you mention'.")
    return True


async def _enable_ai_label(page) -> bool:
    """Locate and turn ON the 'Add AI label' toggle in the Reel settings screen."""
    try:
        direct_switch = await _first_visible(
            page,
            [
                'input[role="switch"][aria-label*="AI label" i]',
                'div[role="switch"][aria-label*="AI label" i]',
                'input[type="checkbox"][aria-label*="AI label" i]',
            ],
            timeout_ms=2500,
        )
        if not direct_switch:
            # Try finding a row containing "Add AI label" with a switch/checkbox inside or clickable to expand
            row = await _first_visible(
                page,
                [
                    'div[role="button"]:has-text("Add AI label")',
                    'label:has-text("Add AI label")',
                    'div:has(> span:text-is("Add AI label"))',
                    'span:text-is("Add AI label")',
                ],
                timeout_ms=2500,
            )
            if row:
                await row.scroll_into_view_if_needed()
                # Check if a switch/checkbox is inside or adjacent to the row
                nested = await _first_visible(
                    page,
                    [
                        'div:has-text("Add AI label") input[type="checkbox"]',
                        'div:has-text("Add AI label") div[role="switch"]',
                        'div:has-text("Add AI label") input[role="switch"]',
                    ],
                    timeout_ms=1200,
                    use_last=True,
                )
                if nested:
                    direct_switch = nested
                else:
                    await row.click()
                    await _human_delay(0.8, 1.4)
                    direct_switch = await _first_visible(
                        page,
                        [
                            'input[role="switch"][aria-label*="AI" i]',
                            'div[role="switch"][aria-label*="AI" i]',
                            'input[type="checkbox"][aria-label*="AI" i]',
                            'div[role="dialog"] div[role="switch"]',
                            'div[role="dialog"] input[type="checkbox"]',
                        ],
                        timeout_ms=2500,
                    )

        if not direct_switch:
            print("[FB_REELS] [4/6] AI label toggle: not found (skipped)", flush=True)
            add_log("SCHEDULER", "warn", "AI label toggle not found in Reel settings.")
            return False

        await direct_switch.scroll_into_view_if_needed()
        aria_checked = await direct_switch.get_attribute("aria-checked")
        is_checked = False
        try:
            is_checked = await direct_switch.is_checked()
        except Exception:
            pass

        if aria_checked != "true" and not is_checked:
            await direct_switch.click()
            await _human_delay(0.6, 1.1)

        # If a nested sub-dialog opened with Done/Save, confirm it
        done_btn = await _first_visible(
            page,
            [
                'div[role="dialog"] div[role="button"]:text-is("Done")',
                'div[role="dialog"] div[role="button"]:text-is("Save")',
                'div[role="dialog"] button:text-is("Done")',
                'div[role="dialog"] button:text-is("Save")',
            ],
            timeout_ms=1000,
        )
        if done_btn:
            await done_btn.click()
            await _human_delay(0.6, 1.0)

        print("[FB_REELS] [4/6] AI label toggle: enabled", flush=True)
        return True
    except Exception as exc:
        print(f"[FB_REELS] [4/6] AI label toggle warning: {exc}", flush=True)
        add_log("SCHEDULER", "warn", f"AI label toggle warning: {exc}")
        return False


async def _wait_enabled_and_click(page, selectors: list[str], timeout_s: float = 25.0, use_last: bool = False) -> bool:
    """Wait until a matching button is visible AND enabled (aria-disabled != 'true'), then click."""
    deadline = asyncio.get_event_loop().time() + timeout_s
    while asyncio.get_event_loop().time() < deadline:
        for sel in selectors:
            try:
                loc = page.locator(sel)
                btn = loc.last if use_last else loc.first
                if await btn.is_visible(timeout=500):
                    aria_dis = await btn.get_attribute("aria-disabled")
                    is_dis = await btn.is_disabled()
                    if aria_dis != "true" and not is_dis:
                        await btn.click()
                        return True
            except Exception:
                continue
        await asyncio.sleep(0.8)
    return False


async def publish_reel_playwright(
    mp4_path: str,
    caption: str,
    first_comment_url: str,
    page_url: str,
) -> dict:
    """Switch to Page profile, publish MP4 to Facebook Reels via Playwright, then comment, pin, and lock."""
    from playwright.async_api import async_playwright

    SESSION_DIR.mkdir(parents=True, exist_ok=True)
    result = {
        "reel_url": None,
        "comment_posted": False,
        "comment_pinned": False,
        "comments_locked": False,
    }
    target_url = first_comment_url or SITE_BASE_URL
    debug_dir = BASE_DIR / "worker"

    async with async_playwright() as pw:
        context = await pw.chromium.launch_persistent_context(
            user_data_dir=str(SESSION_DIR),
            headless=True,
            viewport={"width": 1280, "height": 900},
        )
        page = context.pages[0] if context.pages else await context.new_page()

        # 0. Visit Page first and ensure active session is switched into the Dekhbi Naki Page profile
        print(f"[FB_REELS] [4/6] Checking active Page profile on {page_url}...", flush=True)
        await page.goto(page_url, wait_until="domcontentloaded", timeout=45000)
        await asyncio.sleep(3)

        if "login" in page.url.lower():
            await context.close()
            raise RuntimeError("Facebook session is not logged in. Run python worker/fb_session_init.py first.")

        switch_btn = await _first_visible(
            page,
            [
                'div[role="button"]:has-text("Switch Now")',
                'div[role="button"]:has-text("Switch")',
                'button:has-text("Switch Now")',
                'button:has-text("Switch")',
            ],
            timeout_ms=3500,
        )
        if switch_btn:
            print("[FB_REELS] [4/6] Switching into Dekhbi Naki Page profile...", flush=True)
            await switch_btn.click()
            await asyncio.sleep(4)

        # 1. Open Facebook Reels Composer
        print("[FB_REELS] [4/6] Opening Facebook Reels Composer...", flush=True)
        await page.goto("https://www.facebook.com/reels/create", wait_until="domcontentloaded", timeout=45000)
        await asyncio.sleep(4)

        if "login" in page.url.lower():
            await context.close()
            raise RuntimeError("Facebook session is not logged in. Run python worker/fb_session_init.py first.")

        # 2. Upload MP4 file and wait for preview/Next to become enabled
        print(f"[FB_REELS] [4/6] Uploading MP4 to Reels Composer: {mp4_path}", flush=True)
        file_input = page.locator('input[type="file"]').first
        await file_input.wait_for(state="attached", timeout=20000)
        await file_input.set_input_files(mp4_path)
        await asyncio.sleep(3)

        # 3. Advance composer steps (wait until Next is genuinely enabled before each click)
        print("[FB_REELS] [4/6] Advancing composer steps...", flush=True)
        for step_idx in range(3):
            clicked = await _wait_enabled_and_click(
                page,
                ['div[role="button"]:has-text("Next")', 'button:has-text("Next")'],
                timeout_s=20.0 if step_idx == 0 else 6.0,
            )
            if not clicked:
                break
            await _human_delay(2.0, 3.0)

        # 4. Fill Caption (NO external URL here)
        print("[FB_REELS] [4/6] Filling SFW caption...", flush=True)
        caption_box = page.locator('div[role="textbox"][contenteditable="true"]').first
        await caption_box.wait_for(state="visible", timeout=15000)
        await caption_box.click()
        await caption_box.fill(caption)
        await _human_delay(0.6, 1.0)
        await page.keyboard.press("Escape")
        await _human_delay(0.8, 1.4)

        # 4b. Enable "Add AI label" toggle to avoid unlabeled AI content restriction
        await _enable_ai_label(page)

        # Save pre-publish debug screenshot
        try:
            await page.screenshot(path=str(debug_dir / "debug_reels_before_publish.png"))
        except Exception:
            pass

        # 5. Wait until exact Post / Publish / Share button is enabled, click it, and wait up to 25s
        print("[FB_REELS] [4/6] Waiting for exact Post/Publish/Share button to be enabled...", flush=True)
        pub_clicked = await _wait_enabled_and_click(
            page,
            [
                'div[role="button"]:text-is("Post")',
                'button:text-is("Post")',
                'div[role="button"][aria-label="Post"]',
                'div[role="button"]:text-is("Publish")',
                'button:text-is("Publish")',
                'div[role="button"]:text-is("Share")',
                'button:text-is("Share")',
            ],
            timeout_s=25.0,
            use_last=True,
        )
        if not pub_clicked:
            try:
                await page.screenshot(path=str(debug_dir / "debug_reels_publish.png"))
            except Exception:
                pass
            await context.close()
            raise RuntimeError("Post/Publish/Share button never became enabled in Reels Composer.")

        print("[FB_REELS] [4/6] Post clicked; waiting up to 25s for dialog close/redirect...", flush=True)
        for _ in range(25):
            await asyncio.sleep(1)
            if "/reels/create" not in page.url:
                break
            try:
                settings_open = await page.locator(':text-is("Reel settings")').first.is_visible(timeout=400)
                if not settings_open:
                    break
                body_txt = (await page.locator("body").inner_text(timeout=500)).lower()
                if any(k in body_txt for k in ("your reel is being processed", "your reel was published", "reel shared")):
                    break
            except Exception:
                pass

        try:
            await page.screenshot(path=str(debug_dir / "debug_reels_publish.png"))
        except Exception:
            pass

        # Wait 19s after confirmed publish so Facebook indexes the Reel on /reels/
        print("[FB_REELS] [5/6] Waiting 19s for Reel indexing before opening /reels/...", flush=True)
        await asyncio.sleep(19)

        # 6. Open newly published Reel (must match numeric /reel/<id>, never /reel/?s=tab)
        print(f"[FB_REELS] [5/6] Opening {page_url.rstrip('/')}/reels/ for first comment...", flush=True)
        try:
            await page.goto(f"{page_url.rstrip('/')}/reels/", wait_until="domcontentloaded", timeout=30000)
            await _human_delay(3.5, 5.0)
            reel_hrefs = await page.evaluate(
                """() => Array.from(document.querySelectorAll('a[href*="/reel/"]'))
                    .map(a => a.getAttribute('href') || '')"""
            )
            numeric_href = next((h for h in reel_hrefs if re.search(r"/reel/\d{6,}", h)), None)
            if numeric_href:
                reel_url = numeric_href if numeric_href.startswith("http") else f"https://www.facebook.com{numeric_href}"
                await page.goto(reel_url, wait_until="domcontentloaded", timeout=30000)
                await _human_delay(3.0, 4.5)

                if re.search(r"/reel/\d{6,}", page.url):
                    clean_reel_url = page.url.split("?")[0]
                    result["reel_url"] = clean_reel_url
                    print(f"[FB_REELS] [5/6] Opened numeric Reel URL: {clean_reel_url}", flush=True)

                    # Step 1: Post First Comment
                    result["comment_posted"] = await _post_first_comment(page, target_url)

                    # Step 2: Pin the Comment (only if comment was posted)
                    if result["comment_posted"]:
                        result["comment_pinned"] = await _pin_first_comment(page, target_url)

                    # Step 3: Lock Comments (Only Page Admin / Mentioned Profiles)
                    result["comments_locked"] = await _lock_reel_comments(page)
                else:
                    add_log("SCHEDULER", "warn", f"Post-publish: navigated URL lacks numeric Reel ID ({page.url}).")
            else:
                add_log("SCHEDULER", "warn", "Post-publish: no numeric /reel/<id> card found on /reels/ tab.")
        except Exception as post_exc:
            add_log("SCHEDULER", "warn", f"Post-publish automation partial error: {post_exc}")

        await context.close()
        return result


async def main():
    force = "--force" in sys.argv
    dry_run = "--dry-run" in sys.argv

    print(f"[FB_REELS] [1/6] Loading automation_settings (force={force}, dry_run={dry_run})...", flush=True)
    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1")
    if not settings_rows:
        raise RuntimeError("automation_settings (id=1) not found.")
    settings = settings_rows[0]
    print(
        f"[FB_REELS] [1/6] Settings loaded: enabled={settings.get('fb_reels_enabled')}, "
        f"source={settings.get('fb_reels_source')}, page={settings.get('fb_page_url')}",
        flush=True,
    )

    if settings.get("social_media_master_enabled") is False and not dry_run:
        msg = "FB Reels skipped: Social Media Master Automation is OFF."
        print(f"[FB_REELS] {msg}", flush=True)
        add_log("SCHEDULER", "info", msg)
        return

    if not settings.get("fb_reels_enabled") and not force and not dry_run:
        print("[FB_REELS] Skipped (fb_reels_enabled is OFF).", flush=True)
        return

    history_rows = sb_fetch("fb_reels_history?status=eq.published&select=source_key") or []
    posted_keys = {r["source_key"] for r in history_rows}

    source_mode = settings.get("fb_reels_source") or "safe_photos"
    print(f"[FB_REELS] [2/6] Fetching next unposted photo (source={source_mode}, posted={len(posted_keys)})...", flush=True)
    candidate = pick_next_image(source_mode, posted_keys)
    if not candidate:
        add_log("SCHEDULER", "info", f"FB Auto-Reels: no unposted SFW images found (source={source_mode}).")
        return
    print(f"[FB_REELS] [2/6] Selected image: {candidate['source_key']} -> {candidate['image_url']}", flush=True)

    tmp_mp4 = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
    tmp_mp4.close()

    try:
        print(f"[FB_REELS] [3/6] Rendering 9:16 MP4 Reel into {tmp_mp4.name}...", flush=True)
        reel_meta = create_reel(
            image_paths=candidate.get("image_paths") or [candidate["local_image_path"]],
            output_mp4=tmp_mp4.name,
        )
        print(f"[FB_REELS] [3/6] Rendered Reel: hook={reel_meta['hook_text']} | mp4={reel_meta['output_mp4']}", flush=True)

        if dry_run:
            print("[FB_REELS] Dry run complete — temp MP4 kept at:", tmp_mp4.name, flush=True)
            return

        page_url = settings.get("fb_page_url") or "https://www.facebook.com/dekhbinaki"
        bridge_domain = (settings.get("bridge_base_url") or BRIDGE_BASE_URL).strip().rstrip("/")
        short_comment_url = create_safe_short_link(candidate["comment_url"], bridge_domain)
        print(f"[FB_REELS] [4/6] First-comment Safe-Bridge URL: {short_comment_url}", flush=True)

        auto_hashtags = settings.get("auto_hashtags_enabled", True)
        hashtag_count = int(settings.get("hashtag_count") or 5)
        seed_keywords = settings.get("hashtag_seed_keywords") or ""
        final_caption, added_tags, tag_source = append_hashtags_to_caption(
            reel_meta["caption"],
            reel_meta["hook_text"],
            platform="facebook",
            count=hashtag_count,
            seed_keywords=seed_keywords,
            enabled=bool(auto_hashtags),
        )
        if added_tags:
            add_log(
                "SCHEDULER",
                "info",
                f"FB Hashtag Engine ({tag_source}): {' '.join(added_tags)}",
            )

        pub_result = await publish_reel_playwright(
            tmp_mp4.name,
            final_caption,
            short_comment_url,
            page_url,
        )
        reel_url = pub_result.get("reel_url")

        history_payload = {
            "source_key": candidate["source_key"],
            "image_url": candidate["image_url"],
            "hook_text": reel_meta["hook_text"],
            "caption": final_caption,
            "first_comment_url": short_comment_url,
            "fb_reel_url": reel_url,
            "comment_posted": pub_result["comment_posted"],
            "comment_pinned": pub_result["comment_pinned"],
            "comments_locked": pub_result["comments_locked"],
            "status": "published",
        }
        upsert_reel_history(history_payload)

        if candidate.get("fb_photo_id"):
            try:
                sb_fetch(
                    f"fb_collected_photos?id=eq.{candidate['fb_photo_id']}",
                    "PATCH",
                    {"used_in_reel": True},
                )
            except Exception:
                pass

        add_log(
            "SCHEDULER",
            "success",
            (
                f"FB Reel published: {reel_meta['hook_text']} -> {reel_url or page_url} "
                f"(comment_posted={pub_result['comment_posted']}, "
                f"comment_pinned={pub_result['comment_pinned']}, "
                f"comments_locked={pub_result['comments_locked']})"
            ),
        )
    except Exception as exc:
        if not dry_run:
            try:
                upsert_reel_history(
                    {
                        "source_key": candidate["source_key"],
                        "image_url": candidate["image_url"],
                        "hook_text": "SFW Reel (failed)",
                        "caption": "",
                        "first_comment_url": candidate["comment_url"],
                        "status": "failed",
                        "error_message": str(exc),
                    }
                )
            except Exception:
                pass
            add_log("SCHEDULER", "error", f"FB Reel failed: {exc}")
        raise
    finally:
        if candidate["cleanup_image"] and os.path.exists(candidate["local_image_path"]):
            os.remove(candidate["local_image_path"])
        if not dry_run and os.path.exists(tmp_mp4.name):
            os.remove(tmp_mp4.name)


if __name__ == "__main__":
    asyncio.run(main())
