"""
Syncs `fb_reels_history` and `ig_reels_history` against live Facebook & Instagram Reels.
Checks each published reel URL (plus the Page/Profile reels tab) using persistent sessions
and marks missing/deleted reels clearly without crashing.
"""
import asyncio
import re
import sys
from pathlib import Path
from playwright.async_api import async_playwright

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

WORKER_DIR = Path(__file__).resolve().parent
BASE_DIR = WORKER_DIR.parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from fb_reels_worker import add_log, sb_fetch
from ig_session_init import launch_ig_context

FB_SESSION_DIR = BASE_DIR / "fb_session"
_REEL_ID_RE = re.compile(r"/reel/(\d+)")


async def _check_fb_reels(fb_rows: list[dict], fb_page_url: str) -> tuple[int, int]:
    live_count = 0
    missing_count = 0
    if not fb_rows or not FB_SESSION_DIR.exists():
        return live_count, missing_count

    async with async_playwright() as pw:
        common = {
            "user_data_dir": str(FB_SESSION_DIR),
            "headless": True,
            "args": ["--disable-blink-features=AutomationControlled"],
            "ignore_default_args": ["--enable-automation"],
        }
        try:
            ctx = await pw.chromium.launch_persistent_context(channel="chrome", **common)
        except Exception:
            ctx = await pw.chromium.launch_persistent_context(**common)

        try:
            page = ctx.pages[0] if ctx.pages else await ctx.new_page()

            # Collect visible reel IDs from the Page's /reels/ tab first
            visible_ids: set[str] = set()
            reels_tab = f"{fb_page_url.rstrip('/')}/reels/"
            try:
                await page.goto(reels_tab, wait_until="domcontentloaded", timeout=25000)
                await asyncio.sleep(2.5)
                hrefs = await page.evaluate(
                    """() => Array.from(document.querySelectorAll('a[href*="/reel/"]')).map(a => a.href)"""
                )
                for h in hrefs or []:
                    m = _REEL_ID_RE.search(h)
                    if m:
                        visible_ids.add(m.group(1))
            except Exception:
                pass

            for row in fb_rows:
                fb_url = (row.get("fb_reel_url") or "").strip()
                if not fb_url:
                    continue
                m = _REEL_ID_RE.search(fb_url)
                reel_id = m.group(1) if m else ""

                exists = bool(reel_id and reel_id in visible_ids)
                if not exists:
                    try:
                        await page.goto(fb_url, wait_until="domcontentloaded", timeout=20000)
                        await asyncio.sleep(1.5)
                        body_low = (await page.locator("body").inner_text()).lower()
                        exists = not (
                            "isn't available" in body_low
                            or "content isn't available" in body_low
                            or "page isn't available" in body_low
                            or "page not found" in body_low
                        )
                    except Exception:
                        exists = False

                if exists:
                    live_count += 1
                    if row.get("status") != "published" or row.get("error_message"):
                        sb_fetch(
                            f"fb_reels_history?id=eq.{row['id']}",
                            "PATCH",
                            {"status": "published", "error_message": None},
                        )
                else:
                    missing_count += 1
                    sb_fetch(
                        f"fb_reels_history?id=eq.{row['id']}",
                        "PATCH",
                        {"status": "failed", "error_message": "Missing on Facebook"},
                    )
        finally:
            try:
                await ctx.close()
            except Exception:
                pass

    return live_count, missing_count


async def _check_ig_reels(ig_rows: list[dict], ig_profile_url: str) -> tuple[int, int]:
    live_count = 0
    missing_count = 0
    ig_profile_dir = WORKER_DIR / ".ig_profile"
    if not ig_rows or not ig_profile_dir.exists():
        return live_count, missing_count

    async with async_playwright() as pw:
        ctx = await launch_ig_context(pw, headless=True)
        try:
            page = ctx.pages[0] if ctx.pages else await ctx.new_page()
            visible_hrefs: set[str] = set()
            if ig_profile_url and ig_profile_url.startswith("http"):
                try:
                    await page.goto(f"{ig_profile_url.rstrip('/')}/reels/", wait_until="domcontentloaded", timeout=25000)
                    await asyncio.sleep(2.5)
                    hrefs = await page.evaluate(
                        """() => Array.from(document.querySelectorAll('a[href*="/reel/"]')).map(a => a.getAttribute('href') || '')"""
                    )
                    for h in hrefs or []:
                        visible_hrefs.add(h.strip("/"))
                except Exception:
                    pass

            for row in ig_rows:
                ig_url = (row.get("reel_url") or row.get("ig_reel_url") or "").strip()
                if not ig_url:
                    continue
                path_part = ig_url.replace("https://www.instagram.com", "").strip("/")
                exists = bool(path_part and any(path_part in vh for vh in visible_hrefs))
                if not exists:
                    try:
                        await page.goto(ig_url, wait_until="domcontentloaded", timeout=20000)
                        await asyncio.sleep(1.5)
                        body_low = (await page.locator("body").inner_text()).lower()
                        exists = not (
                            "sorry, this page isn't available" in body_low
                            or "page isn't available" in body_low
                        )
                    except Exception:
                        exists = False

                if exists:
                    live_count += 1
                    if row.get("status") != "published" or row.get("error_message"):
                        sb_fetch(
                            f"ig_reels_history?id=eq.{row['id']}",
                            "PATCH",
                            {"status": "published", "error_message": None},
                        )
                else:
                    missing_count += 1
                    sb_fetch(
                        f"ig_reels_history?id=eq.{row['id']}",
                        "PATCH",
                        {"status": "failed", "error_message": "Missing on Instagram"},
                    )
        finally:
            try:
                await ctx.close()
            except Exception:
                pass

    return live_count, missing_count


async def main():
    settings_rows = sb_fetch("automation_settings?id=eq.1&select=*&limit=1") or []
    cfg = settings_rows[0] if settings_rows else {}
    fb_page_url = (cfg.get("fb_page_url") or "https://www.facebook.com/dekhbinaki").strip()
    ig_profile_url = (cfg.get("ig_profile_url") or "https://www.instagram.com/").strip()

    fb_rows = sb_fetch("fb_reels_history?order=created_at.desc&limit=25") or []
    ig_rows = sb_fetch("ig_reels_history?order=created_at.desc&limit=25") or []

    fb_live, fb_missing = await _check_fb_reels(fb_rows, fb_page_url)
    ig_live, ig_missing = await _check_ig_reels(ig_rows, ig_profile_url)

    add_log(
        "SCHEDULER",
        "success",
        f"Reels History Sync complete: FB ({fb_live} live, {fb_missing} missing) | IG ({ig_live} live, {ig_missing} missing).",
    )


if __name__ == "__main__":
    asyncio.run(main())
