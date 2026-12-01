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
import sys
import tempfile
import urllib.request
from pathlib import Path

from reel_maker import BASE_DIR, SAFE_PHOTOS_DIR, create_reel, is_safe_content

SESSION_DIR = BASE_DIR / "fb_session"
ENV_FILE = BASE_DIR / ".env"


def load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    for k in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SITE_BASE_URL"):
        if os.environ.get(k):
            env[k] = os.environ[k]
    return env


ENV = load_env()
SUPABASE_URL = ENV.get("SUPABASE_URL", "").rstrip("/")
SERVICE_KEY = ENV.get("SUPABASE_SERVICE_ROLE_KEY", "")
SITE_BASE_URL = ENV.get("SITE_BASE_URL", "https://dekhbi-naki.pages.dev").rstrip("/")


def sb_fetch(path: str, method: str = "GET", body: dict | list | None = None):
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
            "Prefer": "return=representation",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else None


def add_log(stage: str, level: str, message: str):
    print(f"[{stage}] [{level.upper()}] {message}", flush=True)
    try:
        sb_fetch("automation_logs", "POST", {"stage": stage, "level": level, "message": message})
    except Exception:
        pass


def pick_next_image(source_mode: str, posted_keys: set[str]) -> dict | None:
    """Return {source_key, local_image_path, cleanup_image, title_hint, comment_url}."""
    if source_mode == "safe_photos":
        SAFE_PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
        exts = {".jpg", ".jpeg", ".png", ".webp"}
        files = sorted(
            [p for p in SAFE_PHOTOS_DIR.iterdir() if p.suffix.lower() in exts],
            key=lambda p: p.name.lower(),
        )
        for p in files:
            key = f"safe_photo:{p.name}"
            if key in posted_keys:
                continue
            if not is_safe_content(p.stem):
                continue
            return {
                "source_key": key,
                "local_image_path": str(p),
                "cleanup_image": False,
                "title_hint": p.stem.replace("_", " ").replace("-", " "),
                "comment_url": SITE_BASE_URL,
                "image_url": p.name,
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
            "title_hint": title,
            "comment_url": row.get("destination_url") or SITE_BASE_URL,
            "image_url": thumb,
        }
    return None


async def publish_reel_playwright(
    mp4_path: str,
    caption: str,
    first_comment_url: str,
    page_url: str,
) -> str | None:
    """Publish MP4 to Facebook Reels via persistent Playwright session and post first comment."""
    from playwright.async_api import async_playwright

    SESSION_DIR.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as pw:
        context = await pw.chromium.launch_persistent_context(
            user_data_dir=str(SESSION_DIR),
            headless=False,
            args=["--start-maximized"],
            no_viewport=True,
        )
        page = context.pages[0] if context.pages else await context.new_page()

        # 1. Open Facebook Reels Composer
        await page.goto("https://www.facebook.com/reels/create", wait_until="domcontentloaded", timeout=45000)
        await asyncio.sleep(4)

        if "login" in page.url.lower():
            await context.close()
            raise RuntimeError("Facebook session is not logged in. Run python worker/fb_session_init.py first.")

        # 2. Upload MP4 file
        file_input = page.locator('input[type="file"]').first
        await file_input.wait_for(state="attached", timeout=20000)
        await file_input.set_input_files(mp4_path)
        await asyncio.sleep(4)

        # 3. Advance composer steps (Next -> Next -> Caption)
        for _ in range(3):
            next_btn = page.locator('div[role="button"]:has-text("Next"), button:has-text("Next")').first
            try:
                if await next_btn.is_visible(timeout=4000):
                    await next_btn.click()
                    await asyncio.sleep(2.5)
            except Exception:
                break

        # 4. Fill Caption (NO external URL here)
        caption_box = page.locator('div[role="textbox"][contenteditable="true"]').first
        await caption_box.wait_for(state="visible", timeout=15000)
        await caption_box.click()
        await caption_box.fill(caption)
        await asyncio.sleep(1.5)

        # 5. Click Publish / Share
        publish_btn = page.locator(
            'div[role="button"]:has-text("Publish"), div[role="button"]:has-text("Share"), button:has-text("Publish")'
        ).last
        await publish_btn.wait_for(state="visible", timeout=15000)
        await publish_btn.click()
        await asyncio.sleep(12)

        # 6. Open Page Reels tab and post First Comment with destination link
        reel_url = None
        try:
            await page.goto(f"{page_url.rstrip('/')}/reels/", wait_until="domcontentloaded", timeout=30000)
            await asyncio.sleep(4)
            first_reel = page.locator('a[href*="/reel/"]').first
            if await first_reel.is_visible(timeout=8000):
                href = await first_reel.get_attribute("href")
                if href:
                    reel_url = href if href.startswith("http") else f"https://www.facebook.com{href}"
                    await page.goto(reel_url, wait_until="domcontentloaded", timeout=30000)
                    await asyncio.sleep(3)
                    comment_box = page.locator('div[role="textbox"][contenteditable="true"]').first
                    if await comment_box.is_visible(timeout=8000):
                        await comment_box.click()
                        await comment_box.type(f"🎬 Watch Full HD 👉 {first_comment_url}", delay=20)
                        await comment_box.press("Enter")
                        await asyncio.sleep(3)
        except Exception:
            pass

        await context.close()
        return reel_url


async def main():
    force = "--force" in sys.argv
    dry_run = "--dry-run" in sys.argv

    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1")
    if not settings_rows:
        raise RuntimeError("automation_settings (id=1) not found.")
    settings = settings_rows[0]

    if not settings.get("fb_reels_enabled") and not force and not dry_run:
        print("[FB_REELS] Skipped (fb_reels_enabled is OFF).")
        return

    history_rows = sb_fetch("fb_reels_history?select=source_key") or []
    posted_keys = {r["source_key"] for r in history_rows}

    source_mode = settings.get("fb_reels_source") or "safe_photos"
    candidate = pick_next_image(source_mode, posted_keys)
    if not candidate:
        add_log("SCHEDULER", "info", f"FB Auto-Reels: no unposted SFW images found (source={source_mode}).")
        return

    tmp_mp4 = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
    tmp_mp4.close()

    try:
        reel_meta = create_reel(
            candidate["local_image_path"],
            tmp_mp4.name,
            title_hint=candidate["title_hint"],
        )
        print("Rendered sample Reel:", reel_meta)

        if dry_run:
            print("Dry run complete — temp MP4 kept at:", tmp_mp4.name)
            return

        page_url = settings.get("fb_page_url") or "https://www.facebook.com/dekhbinaki"
        reel_url = await publish_reel_playwright(
            tmp_mp4.name,
            reel_meta["caption"],
            candidate["comment_url"],
            page_url,
        )

        sb_fetch(
            "fb_reels_history",
            "POST",
            {
                "source_key": candidate["source_key"],
                "image_url": candidate["image_url"],
                "hook_text": reel_meta["hook_text"],
                "caption": reel_meta["caption"],
                "first_comment_url": candidate["comment_url"],
                "fb_reel_url": reel_url,
                "status": "published",
            },
        )
        add_log("SCHEDULER", "success", f"FB Reel published: {reel_meta['hook_text']} -> {reel_url or page_url}")
    except Exception as exc:
        if not dry_run:
            try:
                sb_fetch(
                    "fb_reels_history",
                    "POST",
                    {
                        "source_key": candidate["source_key"],
                        "image_url": candidate["image_url"],
                        "hook_text": candidate["title_hint"],
                        "caption": "",
                        "first_comment_url": candidate["comment_url"],
                        "status": "failed",
                        "error_message": str(exc),
                    },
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
