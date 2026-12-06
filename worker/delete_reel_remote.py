"""
Remote Reel Deletion Helper (Facebook + Instagram)
Navigates to the live Facebook Reel URL (using ./fb_session) and/or live Instagram
Reel URL (using worker/.ig_profile/), deletes the post via Playwright, and removes
the corresponding rows from Supabase `fb_reels_history` and `ig_reels_history`.
"""
import asyncio
import sys
from datetime import datetime, timezone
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


async def _click_first(page, selectors: list[str], timeout_ms: int = 4000) -> bool:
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
    if not fb_reel_url:
        return True, "no_fb_url"
    if not FB_SESSION_DIR.exists():
        return False, "fb_session directory missing"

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
            await page.goto(fb_reel_url, wait_until="domcontentloaded", timeout=30000)
            await asyncio.sleep(3.5)

            body_low = (await page.locator("body").inner_text()).lower()
            if "isn't available" in body_low or "content isn't available" in body_low or "page isn't available" in body_low:
                return True, "already_removed_on_fb"

            opened_menu = await _click_first(
                page,
                [
                    'div[aria-label="More options" i]',
                    'div[aria-label="Actions for this post" i]',
                    'button[aria-label="More options" i]',
                    'div[role="button"][aria-label*="More" i]',
                ],
                timeout_ms=5000,
            )
            if not opened_menu:
                return False, "Could not find More options menu on Facebook Reel"
            await asyncio.sleep(1.2)

            clicked_del = await _click_first(
                page,
                [
                    'div[role="menuitem"]:has-text("Delete reel")',
                    'div[role="menuitem"]:has-text("Delete video")',
                    'div[role="menuitem"]:has-text("Delete")',
                    'span:has-text("Delete reel")',
                    'span:has-text("Delete")',
                ],
                timeout_ms=4000,
            )
            if not clicked_del:
                return False, "Could not find Delete option in Facebook Reel menu"
            await asyncio.sleep(1.5)

            confirmed = await _click_first(
                page,
                [
                    'div[role="dialog"] button:has-text("Delete")',
                    'div[role="dialog"] div[role="button"]:has-text("Delete")',
                    'button:has-text("Delete")',
                ],
                timeout_ms=4000,
            )
            if not confirmed:
                return False, "Could not confirm Facebook Reel deletion dialog"
            await asyncio.sleep(3.0)
            return True, "deleted_from_fb"
        finally:
            try:
                await ctx.close()
            except Exception:
                pass


async def delete_ig_reel_live(ig_reel_url: str) -> tuple[bool, str]:
    if not ig_reel_url:
        return True, "no_ig_url"

    async with async_playwright() as pw:
        ctx = await launch_ig_context(pw, headless=False)
        try:
            page = ctx.pages[0] if ctx.pages else await ctx.new_page()
            await page.goto(ig_reel_url, wait_until="domcontentloaded", timeout=30000)
            await asyncio.sleep(3.5)

            body_low = (await page.locator("body").inner_text()).lower()
            if "sorry, this page isn't available" in body_low:
                return True, "already_removed_on_ig"

            opened_menu = await _click_first(
                page,
                [
                    'svg[aria-label="More options"]',
                    'button[aria-label="More options" i]',
                    'div[role="button"]:has(svg[aria-label="More options"])',
                ],
                timeout_ms=5000,
            )
            if not opened_menu:
                return False, "Could not find More options menu on Instagram Reel"
            await asyncio.sleep(1.2)

            clicked_del = await _click_first(
                page,
                [
                    'button:has-text("Delete")',
                    'div[role="button"]:has-text("Delete")',
                ],
                timeout_ms=4000,
            )
            if not clicked_del:
                return False, "Could not find Delete option in Instagram menu"
            await asyncio.sleep(1.2)

            confirmed = await _click_first(
                page,
                [
                    'div[role="dialog"] button:has-text("Delete")',
                    'button:has-text("Delete")',
                ],
                timeout_ms=4000,
            )
            if not confirmed:
                return False, "Could not confirm Instagram Reel deletion"
            await asyncio.sleep(3.0)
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
    errors: list[str] = []

    if fb_url:
        try:
            ok, msg = await delete_fb_reel_live(fb_url)
            if not ok:
                errors.append(f"FB: {msg}")
        except Exception as exc:
            errors.append(f"FB: {exc}")

    if ig_url:
        try:
            ok, msg = await delete_ig_reel_live(ig_url)
            if not ok:
                errors.append(f"IG: {msg}")
        except Exception as exc:
            errors.append(f"IG: {exc}")

    if errors:
        err_str = "; ".join(errors)
        sb_fetch(
            f"reel_delete_queue?id=eq.{job_id}",
            "PATCH",
            {"status": "failed", "error_message": err_str},
        )
        add_log("SCHEDULER", "error", f"Remote Reel delete failed ({source_key}): {err_str}")
        return

    # Remove dashboard history records now that live posts are deleted
    if fb_id:
        sb_fetch(f"fb_reels_history?id=eq.{fb_id}", "DELETE")
    if ig_id:
        sb_fetch(f"ig_reels_history?id=eq.{ig_id}", "DELETE")

    sb_fetch(
        f"reel_delete_queue?id=eq.{job_id}",
        "PATCH",
        {"status": "completed", "completed_at": datetime.now(timezone.utc).isoformat()},
    )
    add_log("SCHEDULER", "success", f"Deleted Reel from live platform(s) & dashboard ({source_key}).")


async def process_pending_deletions() -> None:
    jobs = sb_fetch("reel_delete_queue?status=eq.pending&order=created_at.asc&limit=5") or []
    for job in jobs:
        await process_delete_job(job)


if __name__ == "__main__":
    asyncio.run(process_pending_deletions())
