"""
Silent Background Listener for 1-Click Dashboard Photo Collection
Polls AutoMode Supabase `automation_settings.fb_photo_scrape_url` every 5 seconds.
Sets working directory explicitly, loads .env via absolute path, redirects None stdout/stderr
for pythonw.exe safety, logs to worker/fb_daemon.log, and never silently exits.
"""
import asyncio
import logging
import os
import sys
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
WORKER_DIR = Path(__file__).resolve().parent
ENV_FILE = BASE_DIR / ".env"
LOG_FILE = WORKER_DIR / "fb_daemon.log"

os.chdir(BASE_DIR)
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

# pythonw.exe sets sys.stdout and sys.stderr to None; redirect them so print() never crashes
if sys.stdout is None:
    sys.stdout = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
if sys.stderr is None:
    sys.stderr = open(LOG_FILE, "a", encoding="utf-8", buffering=1)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.FileHandler(LOG_FILE, encoding="utf-8"),
    ],
)
log = logging.getLogger("fb_daemon")

if ENV_FILE.exists():
    for _line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        if "=" in _line and not _line.strip().startswith("#"):
            _k, _v = _line.split("=", 1)
            os.environ.setdefault(_k.strip(), _v.strip())

from fb_page_photo_scraper import add_log, collect_and_upload_fb_photos, sb_fetch

POLL_INTERVAL_SECONDS = 5


async def daemon_loop():
    log.info("AutoMode FB Daemon started (pid=%s, cwd=%s)", os.getpid(), os.getcwd())
    while True:
        try:
            rows = sb_fetch("automation_settings?id=eq.1&select=fb_photo_scrape_url&limit=1") or []
            target_url = (rows[0].get("fb_photo_scrape_url") or "").strip() if rows else ""
            if target_url:
                log.info("Picked up scrape job: %s", target_url)
                add_log("info", f"Picked up scrape job: {target_url}")
                try:
                    uploaded = await collect_and_upload_fb_photos(target_url, limit=15)
                    log.info("Uploaded %d photos to R2 from %s", uploaded, target_url)
                    add_log("success", f"Uploaded {uploaded} photos to R2 from {target_url}")
                except Exception as job_exc:
                    log.exception("Photo collection failed for %s", target_url)
                    add_log("error", f"Photo collection failed for {target_url}: {job_exc}")
                finally:
                    try:
                        sb_fetch("automation_settings?id=eq.1", "PATCH", {"fb_photo_scrape_url": ""})
                        log.info("Cleared fb_photo_scrape_url queue.")
                    except Exception:
                        log.exception("Failed to clear fb_photo_scrape_url")
        except Exception as poll_exc:
            log.warning("Poll error: %s", poll_exc)

        await asyncio.sleep(POLL_INTERVAL_SECONDS)


def main():
    while True:
        try:
            asyncio.run(daemon_loop())
        except Exception:
            log.exception("Daemon loop crashed; restarting in 5s...")
            time.sleep(5)


if __name__ == "__main__":
    main()
