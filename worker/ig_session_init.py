"""
Persistent Playwright Instagram Session Initializer & Facebook-to-Instagram Profile Sync
Opens https://www.instagram.com/ using the persistent profile at worker/.ig_profile/
so login cookies are saved for automated Instagram Reels publishing.

Run:
  python worker/ig_session_init.py --login
  python worker/ig_session_init.py --check
  python worker/ig_session_init.py --sync-from-facebook
"""
import asyncio
import os
import re
import sys
import tempfile
import urllib.parse
import urllib.request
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

PROFILE_DIR = WORKER_DIR / ".ig_profile"
FB_SESSION_DIR = BASE_DIR / "fb_session"


def _safe_sb_fetch(path: str, method: str = "GET", body: dict | None = None):
    try:
        from fb_reels_worker import sb_fetch

        return sb_fetch(path, method=method, body=body)
    except Exception:
        return None


def _safe_log(level: str, message: str):
    print(f"[IG_SESSION] [{level.upper()}] {message}", flush=True)
    try:
        from fb_reels_worker import add_log

        add_log("SCHEDULER", level, message)
    except Exception:
        pass


def sanitize_ig_username(raw: str) -> str:
    cleaned = re.sub(r"[^a-z0-9._]", "", (raw or "").strip().lower())
    cleaned = re.sub(r"\.{2,}", ".", cleaned).strip(".")
    return cleaned[:30]


async def launch_ig_context(pw, headless: bool = False):
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    common_kwargs = {
        "user_data_dir": str(PROFILE_DIR),
        "headless": headless,
        "args": [
            "--start-maximized",
            "--disable-blink-features=AutomationControlled",
        ],
        "ignore_default_args": ["--enable-automation"],
        "no_viewport": True,
    }
    try:
        return await pw.chromium.launch_persistent_context(channel="chrome", **common_kwargs)
    except Exception:
        return await pw.chromium.launch_persistent_context(**common_kwargs)


async def launch_fb_readonly_context(pw):
    if FB_SESSION_DIR.exists():
        common_kwargs = {
            "user_data_dir": str(FB_SESSION_DIR),
            "headless": True,
            "args": ["--disable-blink-features=AutomationControlled"],
            "ignore_default_args": ["--enable-automation"],
        }
        try:
            return await pw.chromium.launch_persistent_context(channel="chrome", **common_kwargs)
        except Exception:
            return await pw.chromium.launch_persistent_context(**common_kwargs)
    browser = await pw.chromium.launch(headless=True)
    return await browser.new_context()


async def has_ig_session(context) -> bool:
    cookies = await context.cookies("https://www.instagram.com")
    names = {c.get("name") for c in cookies}
    return "sessionid" in names and "ds_user_id" in names


async def inspect_facebook_profile(pw, fb_page_url: str) -> dict[str, str]:
    """Extract Page Name, handle/username, and DP URL from the configured Facebook Page."""
    parsed = urllib.parse.urlparse(fb_page_url)
    slug = parsed.path.strip("/").split("/")[0] if parsed.path.strip("/") else ""
    if slug.lower() in ("profile.php", "pages", "people", "groups", ""):
        slug = ""

    result = {
        "name": "",
        "username": sanitize_ig_username(slug),
        "dp_url": "",
    }

    ctx = await launch_fb_readonly_context(pw)
    try:
        page = ctx.pages[0] if getattr(ctx, "pages", None) else await ctx.new_page()
        await page.goto(fb_page_url, wait_until="domcontentloaded", timeout=30000)
        await asyncio.sleep(3.0)

        meta = await page.evaluate(
            """() => {
                const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '';
                const h1 = document.querySelector('h1')?.innerText || '';
                const ogImage = document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';
                const svgImg = document.querySelector('svg image')?.getAttribute('xlink:href') || '';
                const title = document.title || '';
                return { ogTitle, h1, ogImage, svgImg, title };
            }"""
        )

        raw_name = (meta.get("h1") or meta.get("ogTitle") or meta.get("title") or "").strip()
        raw_name = re.sub(r"\s*\|\s*Facebook.*$", "", raw_name, flags=re.IGNORECASE).strip()
        result["name"] = raw_name
        if not result["username"] and raw_name:
            result["username"] = sanitize_ig_username(raw_name.replace(" ", "_"))
        result["dp_url"] = (meta.get("svgImg") or meta.get("ogImage") or "").strip()
    finally:
        try:
            await ctx.close()
        except Exception:
            pass

    return result


def download_dp_to_temp(dp_url: str) -> str:
    req = urllib.request.Request(
        dp_url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Referer": "https://www.facebook.com/",
        },
    )
    with urllib.request.urlopen(req, timeout=25) as resp:
        data = resp.read()
        ctype = (resp.headers.get("Content-Type") or "").lower()
    if not data or len(data) < 500:
        raise RuntimeError("Downloaded Facebook DP image was empty or too small.")
    suffix = ".png" if "png" in ctype else ".jpg"
    tmp = tempfile.NamedTemporaryFile(suffix=suffix, delete=False)
    tmp.write(data)
    tmp.close()
    return tmp.name


async def sync_ig_profile_from_facebook() -> dict:
    rows = _safe_sb_fetch(
        "automation_settings?id=eq.1&select=fb_page_url,ig_profile_url,ig_sync_name,ig_sync_username,ig_sync_dp_url&limit=1"
    ) or []
    cfg = rows[0] if rows else {}
    fb_page_url = (cfg.get("fb_page_url") or "https://www.facebook.com/dekhbinaki").strip()

    async with async_playwright() as pw:
        fb_info = await inspect_facebook_profile(pw, fb_page_url)
        target_name = (cfg.get("ig_sync_name") or fb_info["name"] or "").strip()
        target_username = sanitize_ig_username(cfg.get("ig_sync_username") or fb_info["username"] or "")
        target_dp_url = (cfg.get("ig_sync_dp_url") or fb_info["dp_url"] or "").strip()

        _safe_log(
            "info",
            f"FB-to-IG sync target: name='{target_name}', username='{target_username}', dp={'yes' if target_dp_url else 'no'}",
        )

        tmp_dp_path = download_dp_to_temp(target_dp_url) if target_dp_url else None
        summary = {
            "dp_updated": False,
            "name_updated": False,
            "username_updated": False,
            "notes": [],
        }

        context = await launch_ig_context(pw, headless=False)
        try:
            page = context.pages[0] if context.pages else await context.new_page()
            await page.goto("https://www.instagram.com/accounts/edit/", wait_until="domcontentloaded")
            await asyncio.sleep(3.5)

            if not await has_ig_session(context):
                raise RuntimeError(
                    "Instagram session is not logged in. Run: python worker/ig_session_init.py --login"
                )

            _safe_sb_fetch("automation_settings?id=eq.1", "PATCH", {"ig_session_verified": True})

            # 1. Update Profile Picture / DP
            if tmp_dp_path:
                try:
                    dp_uploaded = False
                    file_input = page.locator('input[type="file"]').first
                    if await file_input.count() > 0:
                        await file_input.set_input_files(tmp_dp_path)
                        dp_uploaded = True
                    else:
                        for btn_sel in (
                            'button:has-text("Change photo")',
                            'button:has-text("Change profile photo")',
                        ):
                            btn = page.locator(btn_sel).first
                            if await btn.is_visible(timeout=3000):
                                async with page.expect_file_chooser(timeout=8000) as fc_info:
                                    await btn.click()
                                    upload_btn = page.locator('button:has-text("Upload Photo")').first
                                    if await upload_btn.is_visible(timeout=2000):
                                        await upload_btn.click()
                                fc = await fc_info.value
                                await fc.set_files(tmp_dp_path)
                                dp_uploaded = True
                                break
                    if dp_uploaded:
                        await asyncio.sleep(3.5)
                        summary["dp_updated"] = True
                        summary["notes"].append("Profile photo (DP) uploaded")
                    else:
                        summary["notes"].append("DP upload control not found on accounts/edit")
                except Exception as dp_exc:
                    summary["notes"].append(f"DP upload skipped: {dp_exc}")

            # 2. Update Name / Username if editable on accounts/edit
            try:
                for sel in ('input[name="name"]', 'input[aria-label*="Name" i]', 'input[id="pepName"]'):
                    loc = page.locator(sel).first
                    if target_name and await loc.is_visible(timeout=1500) and await loc.is_editable():
                        await loc.fill(target_name)
                        summary["name_updated"] = True
                        break
            except Exception as name_exc:
                summary["notes"].append(f"Name edit skipped: {name_exc}")

            try:
                for sel in ('input[name="username"]', 'input[aria-label*="Username" i]', 'input[id="pepUsername"]'):
                    loc = page.locator(sel).first
                    if target_username and await loc.is_visible(timeout=1500) and await loc.is_editable():
                        await loc.fill(target_username)
                        summary["username_updated"] = True
                        break
            except Exception as user_exc:
                summary["notes"].append(f"Username edit skipped: {user_exc}")

            if summary["name_updated"] or summary["username_updated"]:
                for submit_sel in ('button:has-text("Submit")', 'button[type="submit"]'):
                    btn = page.locator(submit_sel).first
                    if await btn.is_visible(timeout=2000) and await btn.is_enabled():
                        await btn.click()
                        await asyncio.sleep(3.0)
                        break

                body_text = (await page.locator("body").inner_text()).lower()
                if "isn't available" in body_text or "already taken" in body_text or "14 days" in body_text:
                    summary["username_updated"] = False
                    summary["notes"].append("Username unavailable or rate-limited by Instagram")
            else:
                summary["notes"].append(
                    "Name/Username managed via Meta Accounts Center (DP synced; update Name/Handle in Accounts Center if needed)"
                )

            if summary["username_updated"] and target_username:
                _safe_sb_fetch(
                    "automation_settings?id=eq.1",
                    "PATCH",
                    {"ig_profile_url": f"https://www.instagram.com/{target_username}/"},
                )

            _safe_log(
                "success",
                f"FB-to-IG profile sync complete: DP={summary['dp_updated']}, Name={summary['name_updated']}, Username={summary['username_updated']} ({'; '.join(summary['notes'])})",
            )
            return summary
        finally:
            if tmp_dp_path and os.path.exists(tmp_dp_path):
                try:
                    os.remove(tmp_dp_path)
                except Exception:
                    pass
            try:
                await context.close()
            except Exception:
                pass


async def main():
    check_only = "--check" in sys.argv
    sync_profile = "--sync-from-facebook" in sys.argv or "--sync-profile" in sys.argv

    if sync_profile:
        await sync_ig_profile_from_facebook()
        return

    async with async_playwright() as pw:
        context = await launch_ig_context(pw, headless=check_only)
        try:
            page = context.pages[0] if context.pages else await context.new_page()
            await page.goto("https://www.instagram.com/", wait_until="domcontentloaded")
            await asyncio.sleep(2.5)
            logged_in = await has_ig_session(context)

            if check_only:
                profile_handle = ""
                if logged_in:
                    try:
                        await page.goto("https://www.instagram.com/accounts/edit/", wait_until="domcontentloaded")
                        await asyncio.sleep(2.0)
                        _safe_sb_fetch("automation_settings?id=eq.1", "PATCH", {"ig_session_verified": True})
                        handle_loc = page.locator('a[href^="/"][role="link"] span').first
                        if await handle_loc.count() > 0:
                            profile_handle = (await handle_loc.inner_text()).strip()
                    except Exception:
                        pass
                print(
                    f"[IG_SESSION] Profile={PROFILE_DIR} | logged_in={logged_in} | handle={profile_handle or 'unknown'}",
                    flush=True,
                )
                sys.exit(0 if logged_in else 1)

            print(f"[IG_SESSION] Persistent profile active at: {PROFILE_DIR}", flush=True)
            print("[IG_SESSION] Log into Instagram in the Chrome window, then close it when done.", flush=True)
            try:
                await context.wait_for_event("close", timeout=0)
            except Exception:
                pass
            if await has_ig_session(context):
                _safe_sb_fetch("automation_settings?id=eq.1", "PATCH", {"ig_session_verified": True})
        finally:
            try:
                await context.close()
            except Exception:
                pass


if __name__ == "__main__":
    asyncio.run(main())
