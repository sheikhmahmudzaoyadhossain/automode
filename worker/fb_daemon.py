"""
Silent Background Listener for 1-Click Dashboard Photo Collection
Polls AutoMode Supabase `automation_settings.fb_photo_scrape_url` every 5 seconds.
When the user clicks "Collect & Clean Photos" in the dashboard, immediately runs
collect_and_upload_fb_photos(), logs progress to automation_logs, and clears the queue.

Run:
  pythonw worker/fb_daemon.py
"""
import asyncio
import time

from fb_page_photo_scraper import add_log, collect_and_upload_fb_photos, sb_fetch

POLL_INTERVAL_SECONDS = 5


async def daemon_loop():
    print("[FB_DAEMON] Listening for dashboard fb_photo_scrape_url triggers every 5s...", flush=True)
    while True:
        try:
            rows = sb_fetch("automation_settings?id=eq.1&select=fb_photo_scrape_url&limit=1") or []
            target_url = (rows[0].get("fb_photo_scrape_url") or "").strip() if rows else ""
            if target_url:
                add_log("info", f"Collecting... ({target_url})")
                try:
                    uploaded = await collect_and_upload_fb_photos(target_url, limit=15)
                    add_log("success", f"Uploaded {uploaded} photos to R2 from {target_url}")
                except Exception as job_exc:
                    add_log("error", f"Photo collection failed for {target_url}: {job_exc}")
                finally:
                    try:
                        sb_fetch("automation_settings?id=eq.1", "PATCH", {"fb_photo_scrape_url": ""})
                    except Exception:
                        pass
        except Exception as poll_exc:
            print(f"[FB_DAEMON] Poll warning: {poll_exc}", flush=True)
            time.sleep(POLL_INTERVAL_SECONDS)
            continue

        await asyncio.sleep(POLL_INTERVAL_SECONDS)


if __name__ == "__main__":
    asyncio.run(daemon_loop())
