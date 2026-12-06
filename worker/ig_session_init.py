"""
Persistent Playwright Instagram Session Initializer
Opens https://www.instagram.com/ using the persistent profile at worker/.ig_profile/
so login cookies are saved for automated Instagram Reels publishing.

Run:
  python worker/ig_session_init.py --login
  python worker/ig_session_init.py --check
"""
import asyncio
import sys
from pathlib import Path
from playwright.async_api import async_playwright

WORKER_DIR = Path(__file__).resolve().parent
PROFILE_DIR = WORKER_DIR / ".ig_profile"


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


async def has_ig_session(context) -> bool:
    cookies = await context.cookies("https://www.instagram.com")
    names = {c.get("name") for c in cookies}
    return "sessionid" in names and "ds_user_id" in names


async def main():
    check_only = "--check" in sys.argv
    async with async_playwright() as pw:
        context = await launch_ig_context(pw, headless=check_only)
        try:
            page = context.pages[0] if context.pages else await context.new_page()
            await page.goto("https://www.instagram.com/", wait_until="domcontentloaded")
            await asyncio.sleep(2.5)

            if check_only:
                logged_in = await has_ig_session(context)
                print(
                    f"[IG_SESSION] Profile={PROFILE_DIR} | logged_in={logged_in}",
                    flush=True,
                )
                sys.exit(0 if logged_in else 1)

            print(f"[IG_SESSION] Persistent profile active at: {PROFILE_DIR}", flush=True)
            print("[IG_SESSION] Log into Instagram in the Chrome window, then close it when done.", flush=True)
            try:
                await context.wait_for_event("close", timeout=0)
            except Exception:
                pass
        finally:
            try:
                await context.close()
            except Exception:
                pass


if __name__ == "__main__":
    asyncio.run(main())
