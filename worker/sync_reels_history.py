"""
Syncs `fb_reels_history` and `ig_reels_history` against live Facebook & Instagram Reels.
Normalizes Facebook (/reel/<id>, watch/?v=<id>, /videos/<id>) and Instagram (/reel/<code>, /p/<code>)
URLs via canonical IDs, scrolls to collect recent reels, backfills unrecorded live IG reels,
and updates `PUBLISHED` vs `MISSING` status accurately.
"""
import asyncio
import re
import sys
import urllib.parse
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
_FB_ID_RE = re.compile(r"(?:/reel/|/videos/|[?&]v=|/share/r/)([A-Za-z0-9_-]+)")
_IG_CODE_RE = re.compile(r"/(?:reel|p)/([A-Za-z0-9_-]+)")


def _extract_fb_reel_id(url: str) -> str:
    m = _FB_ID_RE.search(url or "")
    return m.group(1) if m else ""


def _extract_ig_shortcode(url: str) -> str:
    m = _IG_CODE_RE.search(url or "")
    return m.group(1) if m else ""


def _upsert_ig_row(payload: dict) -> None:
    encoded_key = urllib.parse.quote(payload["source_key"], safe="")
    existing = sb_fetch(f"ig_reels_history?source_key=eq.{encoded_key}&select=id&limit=1") or []
    if existing:
        sb_fetch(f"ig_reels_history?id=eq.{existing[0]['id']}", "PATCH", payload)
    else:
        sb_fetch("ig_reels_history", "POST", payload)


async def _check_fb_reels(fb_rows: list[dict], fb_page_url: str) -> tuple[int, int, int]:
    live_count = 0
    missing_count = 0
    updated_count = 0
    if not fb_rows or not FB_SESSION_DIR.exists():
        return live_count, missing_count, updated_count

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
            visible_map: dict[str, str] = {}
            reels_tab = f"{fb_page_url.rstrip('/')}/reels/"
            try:
                await page.goto(reels_tab, wait_until="domcontentloaded", timeout=25000)
                await asyncio.sleep(2.0)
                for _ in range(3):
                    hrefs = await page.evaluate(
                        """() => Array.from(document.querySelectorAll('a[href*="/reel/"], a[href*="watch/?v="], a[href*="/videos/"]')).map(a => a.href)"""
                    )
                    for h in hrefs or []:
                        rid = _extract_fb_reel_id(h)
                        if rid and rid not in visible_map:
                            visible_map[rid] = f"https://www.facebook.com/reel/{rid}"
                    await page.evaluate("window.scrollBy(0, 1200)")
                    await asyncio.sleep(1.1)
            except Exception:
                pass

            for row in fb_rows:
                fb_url = (row.get("fb_reel_url") or "").strip()
                if not fb_url:
                    continue
                rid = _extract_fb_reel_id(fb_url)
                canonical_url = visible_map.get(rid) or (
                    f"https://www.facebook.com/reel/{rid}" if rid else fb_url
                )

                exists = bool(rid and rid in visible_map)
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
                    if (
                        (row.get("status") or "").lower() != "published"
                        or row.get("error_message")
                        or (rid and row.get("fb_reel_url") != canonical_url)
                    ):
                        sb_fetch(
                            f"fb_reels_history?id=eq.{row['id']}",
                            "PATCH",
                            {
                                "status": "published",
                                "error_message": None,
                                "fb_reel_url": canonical_url,
                            },
                        )
                        updated_count += 1
                else:
                    missing_count += 1
                    if row.get("status") != "failed" or row.get("error_message") != "Missing on Facebook":
                        sb_fetch(
                            f"fb_reels_history?id=eq.{row['id']}",
                            "PATCH",
                            {"status": "failed", "error_message": "Missing on Facebook"},
                        )
                        updated_count += 1
        finally:
            try:
                await ctx.close()
            except Exception:
                pass

    return live_count, missing_count, updated_count


async def _check_ig_reels(
    ig_rows: list[dict],
    fb_rows: list[dict],
    ig_profile_url: str,
) -> tuple[int, int, int]:
    live_count = 0
    missing_count = 0
    updated_count = 0
    ig_profile_dir = WORKER_DIR / ".ig_profile"
    if not ig_profile_dir.exists():
        return live_count, missing_count, updated_count

    async with async_playwright() as pw:
        ctx = await launch_ig_context(pw, headless=True)
        try:
            page = ctx.pages[0] if ctx.pages else await ctx.new_page()
            visible_map: dict[str, str] = {}
            if ig_profile_url and ig_profile_url.startswith("http"):
                for suffix in ("reels/", ""):
                    try:
                        target = f"{ig_profile_url.rstrip('/')}/{suffix}"
                        await page.goto(target, wait_until="domcontentloaded", timeout=25000)
                        await asyncio.sleep(2.0)
                        for _ in range(3):
                            hrefs = await page.evaluate(
                                """() => Array.from(document.querySelectorAll('a[href*="/reel/"], a[href*="/p/"]')).map(a => a.getAttribute('href') || '')"""
                            )
                            for h in hrefs or []:
                                code = _extract_ig_shortcode(h)
                                if code and code not in visible_map:
                                    visible_map[code] = f"https://www.instagram.com/reel/{code}/"
                            await page.evaluate("window.scrollBy(0, 1200)")
                            await asyncio.sleep(1.1)
                        if visible_map:
                            break
                    except Exception:
                        pass

            recorded_codes = {
                _extract_ig_shortcode(r.get("reel_url") or r.get("ig_reel_url") or "")
                for r in ig_rows
                if (r.get("reel_url") or r.get("ig_reel_url"))
            }
            recorded_codes.discard("")

            for row in ig_rows:
                ig_url = (row.get("reel_url") or row.get("ig_reel_url") or "").strip()
                if not ig_url:
                    continue
                code = _extract_ig_shortcode(ig_url)
                canonical_url = visible_map.get(code) or (
                    f"https://www.instagram.com/reel/{code}/" if code else ig_url
                )

                exists = bool(code and code in visible_map)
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
                    if (
                        (row.get("status") or "").lower() != "published"
                        or row.get("error_message")
                        or (code and ig_url != canonical_url)
                    ):
                        sb_fetch(
                            f"ig_reels_history?id=eq.{row['id']}",
                            "PATCH",
                            {
                                "status": "published",
                                "error_message": None,
                                "reel_url": canonical_url,
                            },
                        )
                        updated_count += 1
                else:
                    missing_count += 1
                    if row.get("status") != "failed" or row.get("error_message") != "Missing on Instagram":
                        sb_fetch(
                            f"ig_reels_history?id=eq.{row['id']}",
                            "PATCH",
                            {"status": "failed", "error_message": "Missing on Instagram"},
                        )
                        updated_count += 1

            # Backfill unrecorded live IG reels onto unlinked FB history rows
            unrecorded_live = [
                url for code, url in visible_map.items() if code not in recorded_codes
            ]
            ig_keys = {r["source_key"] for r in ig_rows if r.get("source_key")}
            unlinked_fb = [
                fb for fb in fb_rows
                if fb.get("source_key")
                and fb["source_key"] not in ig_keys
                and (fb.get("status") or "").lower() == "published"
            ]
            for live_url, fb_match in zip(unrecorded_live, unlinked_fb):
                try:
                    _upsert_ig_row(
                        {
                            "source_key": fb_match["source_key"],
                            "hook_text": fb_match.get("hook_text") or "Instagram Reel",
                            "first_comment": fb_match.get("first_comment_url") or "",
                            "reel_url": live_url,
                            "status": "published",
                            "error_message": None,
                        }
                    )
                    live_count += 1
                    updated_count += 1
                except Exception:
                    pass
        finally:
            try:
                await ctx.close()
            except Exception:
                pass

    return live_count, missing_count, updated_count


async def main():
    settings_rows = sb_fetch("automation_settings?id=eq.1&select=*&limit=1") or []
    cfg = settings_rows[0] if settings_rows else {}
    fb_page_url = (cfg.get("fb_page_url") or "https://www.facebook.com/dekhbinaki").strip()
    ig_profile_url = (cfg.get("ig_profile_url") or "https://www.instagram.com/").strip()

    fb_rows = sb_fetch("fb_reels_history?order=created_at.desc&limit=30") or []
    ig_rows = sb_fetch("ig_reels_history?order=created_at.desc&limit=30") or []

    fb_live, fb_missing, fb_upd = await _check_fb_reels(fb_rows, fb_page_url)
    ig_live, ig_missing, ig_upd = await _check_ig_reels(ig_rows, fb_rows, ig_profile_url)

    total_updated = fb_upd + ig_upd
    add_log(
        "SCHEDULER",
        "success",
        f"Reels History Sync: FB {fb_live} live ({fb_missing} missing) | IG {ig_live} live ({ig_missing} missing) | updated={total_updated}",
    )


if __name__ == "__main__":
    asyncio.run(main())
