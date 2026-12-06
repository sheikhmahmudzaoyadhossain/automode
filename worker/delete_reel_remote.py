"""
Remote Reel Deletion Helper (Facebook + Instagram)
Navigates to the live Facebook Reel URL (using ./fb_session) and/or live Instagram
Reel URL (using worker/.ig_profile/), deletes the post via Playwright if present, and
always removes the corresponding rows from Supabase `fb_reels_history` and `ig_reels_history`.
If a reel is already missing, invalid, or lacks a Delete option, treats it as absent
and deletes the Supabase record immediately without blocking.
"""
import asyncio
import sys
from datetime import datetime, timedelta, timezone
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


async def _click_first(page, selectors: list[str], timeout_ms: int = 3500) -> bool:
    for sel in selectors:
        try:
            loc = page.locator(sel).first
            if await loc.is_visible(timeout=timeout_ms):
                await loc.click()
                return True
        except Exception:
            continue
    return False


async def delete_fb_reel_live(fb_reel_url: str) -> tuple[bool, str]:
    if not fb_reel_url or not fb_reel_url.startswith("http"):
        return True, "no_valid_fb_url"
    if not FB_SESSION_DIR.exists():
        return True, "fb_session_missing_treated_absent"

    async with async_playwright() as pw:
        common = {
            "user_data_dir": str(FB_SESSION_DIR),
            "headless": False,
            "args": ["--disable-blink-features=AutomationControlled"],
            "ignore_default_args": ["--enable-automation"],
        }
        try:
            ctx = await pw.chromium.launch_persistent_context(channel="chrome", **common)
        except Exception:
            ctx = await pw.chromium.launch_persistent_context(**common)

        try:
            page = ctx.pages[0] if ctx.pages else await ctx.new_page()
            try:
                await page.goto(fb_reel_url, wait_until="domcontentloaded", timeout=25000)
            except Exception as nav_exc:
                return True, f"fb_inaccessible_treated_absent ({nav_exc})"
            await asyncio.sleep(2.5)

            body_low = (await page.locator("body").inner_text()).lower()
            if (
                "isn't available" in body_low
                or "content isn't available" in body_low
                or "page isn't available" in body_low
                or "page not found" in body_low
            ):
                return True, "already_removed_on_fb"

            opened_menu = await _click_first(
                page,
                [
                    'div[aria-label="More options" i]',
                    'div[aria-label="Actions for this post" i]',
                    'button[aria-label="More options" i]',
                    'div[role="button"][aria-label*="More" i]',
                ],
                timeout_ms=4000,
            )
            if not opened_menu:
                return True, "fb_menu_not_found_treated_absent"
            await asyncio.sleep(1.0)

            clicked_del = await _click_first(
                page,
                [
                    'div[role="menuitem"]:has-text("Delete reel")',
                    'div[role="menuitem"]:has-text("Delete video")',
                    'div[role="menuitem"]:has-text("Delete")',
                    'span:has-text("Delete reel")',
                    'span:has-text("Delete")',
                ],
                timeout_ms=3500,
            )
            if not clicked_del:
                return True, "fb_delete_option_not_found_treated_absent"
            await asyncio.sleep(1.0)

            confirmed = await _click_first(
                page,
                [
                    'div[role="dialog"] button:has-text("Delete")',
                    'div[role="dialog"] div[role="button"]:has-text("Delete")',
                    'button:has-text("Delete")',
                ],
                timeout_ms=3500,
            )
            if not confirmed:
                return True, "fb_delete_confirm_not_found_treated_absent"
            await asyncio.sleep(2.0)
            return True, "deleted_from_fb"
        finally:
            try:
                await ctx.close()
            except Exception:
                pass


async def delete_ig_reel_live(ig_reel_url: str) -> tuple[bool, str]:
    if not ig_reel_url or not ig_reel_url.startswith("http"):
        return True, "no_valid_ig_url"

    async with async_playwright() as pw:
        ctx = await launch_ig_context(pw, headless=False)
        try:
            page = ctx.pages[0] if ctx.pages else await ctx.new_page()
            try:
                await page.goto(ig_reel_url, wait_until="domcontentloaded", timeout=25000)
            except Exception as nav_exc:
                return True, f"ig_inaccessible_treated_absent ({nav_exc})"
            await asyncio.sleep(2.5)

            body_low = (await page.locator("body").inner_text()).lower()
            if "sorry, this page isn't available" in body_low or "page isn't available" in body_low:
                return True, "already_removed_on_ig"

            opened_menu = await _click_first(
                page,
                [
                    'svg[aria-label="More options"]',
                    'button[aria-label="More options" i]',
                    'div[role="button"]:has(svg[aria-label="More options"])',
                ],
                timeout_ms=4000,
            )
            if not opened_menu:
                return True, "ig_menu_not_found_treated_absent"
            await asyncio.sleep(1.0)

            clicked_del = await _click_first(
                page,
                [
                    'button:has-text("Delete")',
                    'div[role="button"]:has-text("Delete")',
                ],
                timeout_ms=3500,
            )
            if not clicked_del:
                return True, "ig_delete_option_not_found_treated_absent"
            await asyncio.sleep(1.0)

            confirmed = await _click_first(
                page,
                [
                    'div[role="dialog"] button:has-text("Delete")',
                    'button:has-text("Delete")',
                ],
                timeout_ms=3500,
            )
            if not confirmed:
                return True, "ig_delete_confirm_not_found_treated_absent"
            await asyncio.sleep(2.0)
            return True, "deleted_from_ig"
        finally:
            try:
                await ctx.close()
            except Exception:
                pass


async def process_delete_job(job: dict) -> None:
    job_id = job["id"]
    source_key = job.get("source_key") or ""
    fb_id = job.get("fb_history_id")
    ig_id = job.get("ig_history_id")
    fb_url = (job.get("fb_reel_url") or "").strip()
    ig_url = (job.get("ig_reel_url") or "").strip()

    sb_fetch(f"reel_delete_queue?id=eq.{job_id}", "PATCH", {"status": "processing"})
    notes: list[str] = []

    if fb_url:
        try:
            _ok, msg = await delete_fb_reel_live(fb_url)
            notes.append(f"FB: {msg}")
        except Exception as exc:
            notes.append(f"FB: treated_absent ({exc})")

    if ig_url:
        try:
            _ok, msg = await delete_ig_reel_live(ig_url)
            notes.append(f"IG: {msg}")
        except Exception as exc:
            notes.append(f"IG: treated_absent ({exc})")

    # Always remove dashboard history records cleanly
    if fb_id:
        sb_fetch(f"fb_reels_history?id=eq.{fb_id}", "DELETE")
    if ig_id:
        sb_fetch(f"ig_reels_history?id=eq.{ig_id}", "DELETE")

    sb_fetch(
        f"reel_delete_queue?id=eq.{job_id}",
        "PATCH",
        {"status": "completed", "completed_at": datetime.now(timezone.utc).isoformat()},
    )
    summary = ", ".join(notes) if notes else "removed from dashboard"
    add_log("SCHEDULER", "info", f"Reel removed ({source_key}): {summary}")


async def expire_stale_processing() -> None:
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=3)).isoformat()
    try:
        sb_fetch(
            f"reel_delete_queue?status=eq.processing&created_at=lt.{cutoff}",
            "PATCH",
            {"status": "failed", "error_message": "Expired stale processing lock"},
        )
    except Exception:
        pass


async def process_pending_deletions() -> None:
    await expire_stale_processing()
    jobs = sb_fetch("reel_delete_queue?status=eq.pending&order=created_at.asc&limit=5") or []
    for job in jobs:
        await process_delete_job(job)


if __name__ == "__main__":
    asyncio.run(process_pending_deletions())
