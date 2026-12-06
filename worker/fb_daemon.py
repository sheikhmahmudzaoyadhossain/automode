"""
Silent Background Listener for 1-Click Dashboard Photo Collection
Polls AutoMode Supabase `automation_settings.fb_photo_scrape_url` every 5 seconds.
Sets working directory explicitly, loads .env via absolute path, redirects None stdout/stderr
for pythonw.exe safety, logs to worker/fb_daemon.log, and never silently exits.
"""
import asyncio
import logging
import os
import subprocess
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


async def _run_worker_script(script_name: str, *args: str) -> None:
    script_path = WORKER_DIR / script_name
    proc = await asyncio.create_subprocess_exec(
        sys.executable,
        str(script_path),
        *args,
        cwd=str(BASE_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    out, _ = await proc.communicate()
    decoded = (out or b"").decode("utf-8", errors="replace").strip()
    if decoded:
        log.info("[%s] %s", script_name, decoded[-1200:])
    if proc.returncode != 0:
        raise RuntimeError(f"{script_name} exited with code {proc.returncode}")


async def daemon_loop():
    log.info("AutoMode FB/IG Daemon started (pid=%s, cwd=%s)", os.getpid(), os.getcwd())
    while True:
        try:
            rows = sb_fetch(
                "automation_settings?id=eq.1&select=fb_photo_scrape_url,manual_reel_trigger,ig_profile_sync_requested&limit=1"
            ) or []
            row = rows[0] if rows else {}
            target_url = (row.get("fb_photo_scrape_url") or "").strip()
            manual_trigger = (row.get("manual_reel_trigger") or "").strip().lower()
            ig_sync_requested = bool(row.get("ig_profile_sync_requested"))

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

            if ig_sync_requested:
                log.info("Picked up ig_profile_sync_requested=true")
                try:
                    await _run_worker_script("ig_session_init.py", "--sync-from-facebook")
                except Exception as sync_exc:
                    log.exception("IG profile sync failed")
                    add_log("error", f"Instagram profile sync failed: {sync_exc}")
                finally:
                    try:
                        sb_fetch(
                            "automation_settings?id=eq.1",
                            "PATCH",
                            {"ig_profile_sync_requested": False},
                        )
                        log.info("Cleared ig_profile_sync_requested.")
                    except Exception:
                        log.exception("Failed to clear ig_profile_sync_requested")

            if manual_trigger in ("facebook", "instagram", "both"):
                log.info("Picked up manual_reel_trigger=%s", manual_trigger)
                try:
                    if manual_trigger in ("facebook", "both"):
                        await _run_worker_script("fb_reels_worker.py", "--force")
                    if manual_trigger in ("instagram", "both"):
                        await _run_worker_script("ig_reels_worker.py", "--force")
                except Exception as reel_exc:
                    log.exception("Manual reel trigger failed (%s)", manual_trigger)
                    add_log("error", f"Manual reel post failed ({manual_trigger}): {reel_exc}")
                finally:
                    try:
                        sb_fetch("automation_settings?id=eq.1", "PATCH", {"manual_reel_trigger": ""})
                        log.info("Cleared manual_reel_trigger.")
                    except Exception:
                        log.exception("Failed to clear manual_reel_trigger")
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
