"""
Silent Background Listener for Dashboard Triggers:
  - fb_photo_scrape_url (Collect & Send)
  - manual_reel_trigger (Post Now: facebook | instagram | both)
  - ig_profile_sync_requested (Sync IG Name, Username & DP from Facebook)
  - reel_delete_queue (Live deletion of FB & IG Reels + Supabase cleanup)
  - worker_heartbeat_at (Online/Offline indicator in dashboard)
"""
import asyncio
import logging
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
WORKER_DIR = Path(__file__).resolve().parent
ENV_FILE = BASE_DIR / ".env"
LOG_FILE = WORKER_DIR / "fb_daemon.log"

os.chdir(BASE_DIR)
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

if sys.stdout is None:
    sys.stdout = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
if sys.stderr is None:
    sys.stderr = open(LOG_FILE, "a", encoding="utf-8", buffering=1)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.FileHandler(LOG_FILE, encoding="utf-8"),
        logging.StreamHandler(sys.stdout),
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
HEARTBEAT_INTERVAL_SECONDS = 25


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
        log.info("[%s] %s", script_name, decoded[-1500:])
    if proc.returncode != 0:
        raise RuntimeError(f"{script_name} exited with code {proc.returncode}: {decoded[-400:]}")


async def _run_node_pipeline(*args: str) -> None:
    node_bin = shutil.which("node") or "node"
    script_path = WORKER_DIR / "run_pipeline.mjs"
    proc = await asyncio.create_subprocess_exec(
        node_bin,
        str(script_path),
        *args,
        cwd=str(BASE_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    out, _ = await proc.communicate()
    decoded = (out or b"").decode("utf-8", errors="replace").strip()
    if decoded:
        log.info("[run_pipeline.mjs] %s", decoded[-1500:])
    if proc.returncode != 0:
        raise RuntimeError(f"run_pipeline.mjs exited with code {proc.returncode}: {decoded[-400:]}")


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


async def daemon_loop():
    log.info("AutoMode FB/IG Daemon started (pid=%s, cwd=%s)", os.getpid(), os.getcwd())
    last_heartbeat = 0.0
    last_pipeline_run_mono = 0.0

    while True:
        try:
            now = time.monotonic()
            if now - last_heartbeat >= HEARTBEAT_INTERVAL_SECONDS:
                last_heartbeat = now
                try:
                    sb_fetch(
                        "automation_settings?id=eq.1",
                        "PATCH",
                        {"worker_heartbeat_at": datetime.now(timezone.utc).isoformat()},
                    )
                except Exception:
                    pass

            rows = sb_fetch("automation_settings?id=eq.1&select=*&limit=1") or []
            row = rows[0] if rows else {}
            social_master_enabled = row.get("social_media_master_enabled", True) is not False
            target_url = (row.get("fb_photo_scrape_url") or "").strip()
            manual_trigger = (row.get("manual_reel_trigger") or "").strip().lower()
            manual_source_key = (row.get("manual_reel_source_key") or "").strip()
            ig_sync_requested = bool(row.get("ig_profile_sync_requested"))
            reels_history_sync_requested = bool(row.get("reels_history_sync_requested"))

            if not social_master_enabled:
                # Standby mode: clear any queued scrape/post triggers cleanly without launching Playwright or FFmpeg
                if target_url:
                    add_log("warn", "Collect & Send skipped: Social Media Master Automation is OFF.")
                    try:
                        sb_fetch("automation_settings?id=eq.1", "PATCH", {"fb_photo_scrape_url": ""})
                    except Exception:
                        pass
                if manual_trigger in ("facebook", "instagram", "both"):
                    add_log("warn", f"Manual Reel Post ({manual_trigger}) skipped: Social Media Master Automation is OFF.")
                    try:
                        sb_fetch(
                            "automation_settings?id=eq.1",
                            "PATCH",
                            {"manual_reel_trigger": "", "manual_reel_source_key": ""},
                        )
                    except Exception:
                        try:
                            sb_fetch("automation_settings?id=eq.1", "PATCH", {"manual_reel_trigger": ""})
                        except Exception:
                            pass
                if ig_sync_requested:
                    try:
                        sb_fetch("automation_settings?id=eq.1", "PATCH", {"ig_profile_sync_requested": False})
                    except Exception:
                        pass
            else:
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
                            sb_fetch("automation_settings?id=eq.1", "PATCH", {"ig_profile_sync_requested": False})
                        except Exception:
                            log.exception("Failed to clear ig_profile_sync_requested")

                if manual_trigger in ("facebook", "instagram", "both"):
                    log.info("Picked up manual_reel_trigger=%s source_key=%s", manual_trigger, manual_source_key or "auto")
                    try:
                        if manual_trigger in ("facebook", "both"):
                            await _run_worker_script("fb_reels_worker.py", "--force")
                        if manual_trigger in ("instagram", "both"):
                            if manual_source_key:
                                await _run_worker_script("ig_reels_worker.py", "--force", "--source-key", manual_source_key)
                            else:
                                await _run_worker_script("ig_reels_worker.py", "--force")
                    except Exception as reel_exc:
                        log.exception("Manual reel trigger failed (%s)", manual_trigger)
                        add_log("error", f"Manual reel post failed ({manual_trigger}): {reel_exc}")
                    finally:
                        try:
                            sb_fetch(
                                "automation_settings?id=eq.1",
                                "PATCH",
                                {"manual_reel_trigger": "", "manual_reel_source_key": ""},
                            )
                            log.info("Cleared manual_reel_trigger.")
                        except Exception:
                            try:
                                sb_fetch("automation_settings?id=eq.1", "PATCH", {"manual_reel_trigger": ""})
                            except Exception:
                                log.exception("Failed to clear manual_reel_trigger")

            if reels_history_sync_requested:
                log.info("Picked up reels_history_sync_requested=true")
                try:
                    await _run_worker_script("sync_reels_history.py")
                except Exception as hsync_exc:
                    log.exception("Reels history sync failed")
                    add_log("error", f"Reels history sync failed: {hsync_exc}")
                finally:
                    try:
                        sb_fetch(
                            "automation_settings?id=eq.1",
                            "PATCH",
                            {"reels_history_sync_requested": False},
                        )
                        log.info("Cleared reels_history_sync_requested.")
                    except Exception:
                        log.exception("Failed to clear reels_history_sync_requested")

            try:
                del_jobs = sb_fetch("reel_delete_queue?status=eq.pending&order=created_at.asc&limit=3") or []
                if del_jobs:
                    log.info("Picked up %d pending reel deletion job(s).", len(del_jobs))
                    await _run_worker_script("delete_reel_remote.py")
            except Exception as del_exc:
                log.warning("Delete queue check/run warning: %s", del_exc)

            try:
                missing_thumbs = sb_fetch(
                    "automation_queue?or=(thumbnail_url.is.null,thumbnail_url.eq.,thumbnail_url.ilike.*preview.mp4.jpg*)&select=id&limit=1"
                ) or []
                if missing_thumbs:
                    await _run_worker_script("video_thumb_gen.py")
            except Exception as thumb_exc:
                log.warning("Video thumbnail check/run warning: %s", thumb_exc)

            tg_queued = 0
            try:
                from telegram_inbox import maybe_post_backup_group_notice, poll_telegram_inbox
                tg_queued = await poll_telegram_inbox()
                await maybe_post_backup_group_notice(row)
            except Exception as tg_exc:
                log.warning("Telegram inbox poll warning: %s", tg_exc)

            # Persistent 24/7 Website Auto-Scan & Queue Pipeline Loop (independent of browser)
            try:
                master_auto_mode = bool(row.get("master_auto_mode"))
                auto_upload_on = bool(row.get("auto_upload", row.get("auto_uploader_enabled")))
                auto_link_on = bool(row.get("auto_link"))
                auto_tg_on = bool(row.get("auto_telegram"))
                interval_mins = max(int(row.get("scan_interval_minutes") or 60), 5)
                last_scan_dt = _parse_iso_utc(row.get("last_auto_scan_at"))
                now_utc = datetime.now(timezone.utc)
                scan_due = master_auto_mode and (
                    last_scan_dt is None
                    or (now_utc - last_scan_dt).total_seconds() >= interval_mins * 60
                )
                should_run_pipeline = False

                if scan_due and (now - last_pipeline_run_mono >= 60.0):
                    log.info(
                        "Website Auto-Scan due (%d-min interval); triggering run_pipeline.mjs...",
                        interval_mins,
                    )
                    try:
                        sb_fetch(
                            "automation_settings?id=eq.1",
                            "PATCH",
                            {"last_auto_scan_at": now_utc.isoformat()},
                        )
                    except Exception:
                        pass
                    should_run_pipeline = True
                elif tg_queued > 0 and (auto_upload_on or auto_link_on or auto_tg_on):
                    log.info(
                        "Telegram Inbox queued %d new item(s); immediately triggering upload/publish pipeline...",
                        tg_queued,
                    )
                    should_run_pipeline = True
                elif (auto_upload_on or auto_link_on or auto_tg_on) and (now - last_pipeline_run_mono >= 30.0):
                    pending_work = False
                    if auto_upload_on:
                        u_rows = sb_fetch("automation_queue?upload_status=eq.pending&select=id&limit=1") or []
                        if u_rows:
                            pending_work = True
                    if not pending_work and auto_link_on:
                        l_rows = sb_fetch(
                            "automation_queue?upload_status=eq.uploaded&link_status=eq.pending&select=id&limit=1"
                        ) or []
                        if l_rows:
                            pending_work = True
                    if not pending_work and auto_tg_on:
                        t_rows = sb_fetch(
                            "automation_queue?upload_status=eq.uploaded&link_status=eq.ready&telegram_status=eq.pending&select=id&limit=1"
                        ) or []
                        if t_rows:
                            pending_work = True
                    if pending_work:
                        log.info("Pending auto-pipeline work detected; running run_pipeline.mjs --skip-scrape...")
                        should_run_pipeline = True

                if should_run_pipeline:
                    last_pipeline_run_mono = time.monotonic()
                    try:
                        if scan_due:
                            await _run_node_pipeline("--due-scrape")
                        else:
                            await _run_node_pipeline("--skip-scrape")
                    except Exception as pipe_exc:
                        log.exception("Website auto-pipeline run failed")
                        add_log("error", f"Website auto-pipeline failed: {pipe_exc}")
            except Exception as sched_exc:
                log.warning("Website auto-scan scheduler warning: %s", sched_exc)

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
