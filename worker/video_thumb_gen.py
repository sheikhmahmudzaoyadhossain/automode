"""
Video Frame Thumbnail Generator for AutoMode Queue Items
Finds any `automation_queue` items with empty/placeholder `thumbnail_url` and a direct video URL
in `video_parts`, extracts a clean JPEG frame via FFmpeg (around 3s with 1s/0s fallback),
uploads to R2 (or falls back to a compact data URI), and updates `automation_queue.thumbnail_url`.
"""
import base64
import hashlib
import os
import re
import subprocess
import sys
import tempfile
import urllib.parse
from pathlib import Path

import imageio_ffmpeg

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from fb_page_photo_scraper import add_log, sb_fetch, upload_bytes_to_r2

_DIRECT_VID_RE = re.compile(r"\.(mp4|webm|m3u8|mov|mkv)(?:/|\?|$)", re.IGNORECASE)


def extract_video_frame(video_url: str, source_post_url: str = "") -> bytes | None:
    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    parsed = urllib.parse.urlparse(source_post_url or video_url)
    origin = f"{parsed.scheme}://{parsed.netloc}/" if parsed.scheme and parsed.netloc else ""
    headers = (
        f"Referer: {origin}\r\n"
        "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36\r\n"
    )

    tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False)
    tmp.close()
    try:
        for seek in ("00:00:03.0", "00:00:01.0", "00:00:00.0"):
            cmd = [ffmpeg_exe, "-y"]
            if origin:
                cmd += ["-headers", headers]
            cmd += [
                "-ss",
                seek,
                "-i",
                video_url,
                "-frames:v",
                "1",
                "-vf",
                "scale=640:-2",
                "-q:v",
                "3",
                tmp.name,
            ]
            res = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=35)
            if res.returncode == 0 and os.path.exists(tmp.name) and os.path.getsize(tmp.name) > 800:
                return Path(tmp.name).read_bytes()
        return None
    finally:
        if os.path.exists(tmp.name):
            os.remove(tmp.name)


def generate_missing_video_thumbnails(limit: int = 10) -> int:
    rows = sb_fetch(
        f"automation_queue?or=(thumbnail_url.is.null,thumbnail_url.eq.,thumbnail_url.ilike.*preview.mp4.jpg*)&order=created_at.desc&limit={limit}"
    ) or []
    if not rows:
        return 0

    settings_rows = sb_fetch("automation_settings?id=eq.1&select=*&limit=1") or []
    settings = settings_rows[0] if settings_rows else {}

    updated = 0
    for item in rows:
        parts = item.get("video_parts") or []
        vid_url = next((p for p in parts if isinstance(p, str) and _DIRECT_VID_RE.search(p)), None)
        if not vid_url:
            continue

        frame_bytes = extract_video_frame(vid_url, item.get("source_post_url") or "")
        if not frame_bytes:
            continue

        thumb_url = None
        r2_key = item.get("r2_key")
        if settings.get("r2_enabled") and settings.get("r2_endpoint"):
            try:
                digest = hashlib.sha256(vid_url.encode("utf-8")).hexdigest()[:20]
                r2_key = f"thumbnails/vid_{digest}.jpg"
                thumb_url = upload_bytes_to_r2(settings, r2_key, frame_bytes, "image/jpeg")
            except Exception:
                thumb_url = None

        if not thumb_url:
            b64 = base64.b64encode(frame_bytes).decode("ascii")
            thumb_url = f"data:image/jpeg;base64,{b64}"

        sb_fetch(
            f"automation_queue?id=eq.{item['id']}",
            "PATCH",
            {"thumbnail_url": thumb_url, "r2_key": r2_key},
        )
        updated += 1
        add_log("info", f"Generated video frame thumbnail for queue item: {item.get('title') or item['id']}")

    return updated


if __name__ == "__main__":
    count = generate_missing_video_thumbnails()
    print(f"[VIDEO_THUMB] Generated {count} thumbnail(s).", flush=True)
