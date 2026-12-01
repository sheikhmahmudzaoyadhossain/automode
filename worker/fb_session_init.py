"""
Persistent Playwright Facebook Session Initializer
Opens https://www.facebook.com/ using the persistent profile at ./fb_session
so login cookies and Page switcher state are saved for automated Reels publishing.
"""
import asyncio
from pathlib import Path
from playwright.async_api import async_playwright

SESSION_DIR = Path(__file__).resolve().parent.parent / "fb_session"


async def main():
    SESSION_DIR.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as pw:
        context = await pw.chromium.launch_persistent_context(
            user_data_dir=str(SESSION_DIR),
            headless=False,
            args=["--start-maximized"],
            no_viewport=True,
        )
        page = context.pages[0] if context.pages else await context.new_page()
        await page.goto("https://www.facebook.com/", wait_until="domcontentloaded")
        print(f"Persistent profile active at: {SESSION_DIR}")
        print("Log in if needed, then close the browser window when done.")
        try:
            await context.wait_for_event("close", timeout=0)
        except Exception:
            pass


if __name__ == "__main__":
    asyncio.run(main())
