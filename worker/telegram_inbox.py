"""
Telegram Bot Inbox Video/Media Collector for AutoMode
Polls Telegram Bot `getUpdates`, accepts media ONLY from authorized admin `@aotoadder`
(configurable via `automation_settings.telegram_admin_username`, case-insensitive),
groups `media_group_id` albums and consecutive items within a 3-second batch window,
preserves Part 1, Part 2, Part 3... ordering, generates frame thumbnails via FFmpeg when
no photo is attached, and inserts into `automation_queue`.
"""
import asyncio
import base64
import hashlib
import json
import os
import sys
import urllib.parse
import urllib.request
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from fb_page_photo_scraper import sb_fetch, upload_bytes_to_r2
from video_thumb_gen import extract_video_frame

OFFSET_FILE = WORKER_DIR / ".tg_offset.txt"


def _tg_log(level: str, message: str) -> None:
    print(f"[TG_INBOX] [{level.upper()}] {message}", flush=True)
    try:
        sb_fetch("automation_logs", "POST", {"stage": "TELEGRAM", "level": level, "message": message})
    except Exception:
        pass


def _tg_api(bot_token: str, method: str, params: dict | None = None) -> dict:
    url = f"https://api.telegram.org/bot{bot_token}/{method}"
    data = json.dumps(params).encode("utf-8") if params is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method="POST" if params is not None else "GET",
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _download_tg_file(bot_token: str, file_id: str) -> tuple[bytes, str, str]:
    info = _tg_api(bot_token, "getFile", {"file_id": file_id})
    file_path = (info.get("result") or {}).get("file_path") or ""
    if not file_path:
        raise RuntimeError(f"Telegram getFile returned empty file_path for {file_id}")
    dl_url = f"https://api.telegram.org/file/bot{bot_token}/{file_path}"
    req = urllib.request.Request(dl_url, headers={"User-Agent": "AutoModeTG/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        payload = resp.read()
    return payload, file_path, dl_url


def _load_offset(settings: dict) -> int:
    db_off = int(settings.get("telegram_update_offset") or 0)
    file_off = 0
    if OFFSET_FILE.exists():
        try:
            file_off = int(OFFSET_FILE.read_text(encoding="utf-8").strip() or 0)
        except Exception:
            file_off = 0
    return max(db_off, file_off)


def _save_offset(offset: int) -> None:
    try:
        OFFSET_FILE.write_text(str(offset), encoding="utf-8")
    except Exception:
        pass
    try:
        sb_fetch("automation_settings?id=eq.1", "PATCH", {"telegram_update_offset": offset})
    except Exception:
        pass


def _extract_media_from_msg(msg: dict) -> dict | None:
    vid = msg.get("video") or msg.get("animation")
    doc = msg.get("document")
    if not vid and doc and str(doc.get("mime_type") or "").lower().startswith("video/"):
        vid = doc

    photos = msg.get("photo") or []
    best_photo = photos[-1] if isinstance(photos, list) and photos else None
    if not vid and not best_photo:
        return None

    thumb_obj = (vid or {}).get("thumbnail") or (vid or {}).get("thumb")
    return {
        "message_id": msg.get("message_id"),
        "chat_id": (msg.get("chat") or {}).get("id"),
        "date": int(msg.get("date") or 0),
        "media_group_id": str(msg.get("media_group_id") or ""),
        "caption": (msg.get("caption") or msg.get("text") or "").strip(),
        "video_file_id": (vid or {}).get("file_id"),
        "video_name": (vid or {}).get("file_name") or "",
        "video_mime": (vid or {}).get("mime_type") or "video/mp4",
        "video_thumb_file_id": (thumb_obj or {}).get("file_id"),
        "photo_file_id": (best_photo or {}).get("file_id"),
    }


async def poll_telegram_inbox() -> int:
    rows = sb_fetch("automation_settings?id=eq.1&select=*&limit=1") or []
    settings = rows[0] if rows else {}
    bot_token = (settings.get("telegram_bot_token") or os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()
    if not bot_token:
        return 0

    raw_admins = settings.get("telegram_admin_usernames")
    allowed_admins: set[str] = set()
    if isinstance(raw_admins, list):
        for u in raw_admins:
            cleaned = str(u).strip().lstrip("@").lower()
            if cleaned:
                allowed_admins.add(cleaned)
    if not allowed_admins:
        fallback_admin = (settings.get("telegram_admin_username") or "aotoadder").strip().lstrip("@").lower()
        if fallback_admin:
            allowed_admins.add(fallback_admin)
    offset = _load_offset(settings)

    res = _tg_api(
        bot_token,
        "getUpdates",
        {"offset": offset, "timeout": 1, "allowed_updates": ["message"]},
    )
    updates = res.get("result") or []
    if not updates:
        return 0

    # Wait 3 seconds if any media update arrived so full albums / multi-part batches settle
    has_media = any(_extract_media_from_msg(u.get("message") or {}) for u in updates)
    if has_media:
        await asyncio.sleep(3.0)
        res2 = _tg_api(
            bot_token,
            "getUpdates",
            {"offset": offset, "timeout": 1, "allowed_updates": ["message"]},
        )
        updates = res2.get("result") or updates

    max_update_id = max(int(u["update_id"]) for u in updates)
    authorized_items: list[dict] = []

    for u in updates:
        msg = u.get("message") or {}
        if not msg:
            continue
        sender = ((msg.get("from") or {}).get("username") or "").strip().lstrip("@").lower()
        media = _extract_media_from_msg(msg)
        if not media:
            continue
        if not sender or sender not in allowed_admins:
            _tg_log(
                "warn",
                f"Ignored Telegram inbox media from unauthorized sender @{sender or 'unknown'} (allowed: {', '.join('@' + a for a in sorted(allowed_admins))}).",
            )
            continue
        authorized_items.append({"media": media, "sender": sender})

    if not authorized_items:
        _save_offset(max_update_id + 1)
        return 0

    # Sort strictly by message_id so Part 1, Part 2, Part 3... order is preserved
    authorized_items.sort(key=lambda item: int(item["media"]["message_id"] or 0))

    # Group by media_group_id, or consecutive messages within 3 seconds from same chat
    batches: list[list[dict]] = []
    for entry in authorized_items:
        item = entry["media"]
        if not batches:
            batches.append([entry])
            continue
        prev_batch = batches[-1]
        prev = prev_batch[-1]["media"]
        same_group = bool(item["media_group_id"] and item["media_group_id"] == prev["media_group_id"])
        close_in_time = (
            not item["media_group_id"]
            and not prev["media_group_id"]
            and item["chat_id"] == prev["chat_id"]
            and abs(item["date"] - prev["date"]) <= 3
        )
        if same_group or close_in_time:
            prev_batch.append(entry)
        else:
            batches.append([entry])

    use_r2 = bool(settings.get("r2_enabled") and settings.get("r2_endpoint"))
    queued_count = 0

    for raw_batch in batches:
        sender_name = raw_batch[0]["sender"]
        batch = [e["media"] for e in raw_batch]
        first_msg_id = batch[0]["message_id"]
        chat_id = batch[0]["chat_id"]
        caption = next((m["caption"] for m in batch if m["caption"]), "")
        first_vname = next((m["video_name"] for m in batch if m["video_name"]), "")

        video_urls: list[str] = []
        photo_urls: list[str] = []
        thumb_url = ""
        r2_key = None

        for idx, m in enumerate(batch, start=1):
            if m["video_file_id"]:
                try:
                    raw_bytes, file_path, dl_url = _download_tg_file(bot_token, m["video_file_id"])
                    if use_r2:
                        ext = Path(file_path).suffix or ".mp4"
                        vkey = f"inbox-videos/tg_{first_msg_id}_part{idx}{ext}"
                        v_url = upload_bytes_to_r2(settings, vkey, raw_bytes, m["video_mime"])
                        video_urls.append(v_url)
                    else:
                        video_urls.append(dl_url)
                except Exception as v_exc:
                    _tg_log("warn", f"Failed to download/upload TG video part {idx}: {v_exc}")

            if m["photo_file_id"] and not thumb_url:
                try:
                    p_bytes, file_path, p_dl_url = _download_tg_file(bot_token, m["photo_file_id"])
                    if use_r2:
                        ext = Path(file_path).suffix or ".jpg"
                        pkey = f"thumbnails/tg_{first_msg_id}_photo{ext}"
                        p_url = upload_bytes_to_r2(settings, pkey, p_bytes, "image/jpeg")
                        photo_urls.append(p_url)
                        thumb_url = p_url
                        r2_key = pkey
                    else:
                        photo_urls.append(p_dl_url)
                        thumb_url = p_dl_url
                except Exception:
                    pass

            if not thumb_url and m["video_thumb_file_id"]:
                try:
                    t_bytes, _fp, t_dl_url = _download_tg_file(bot_token, m["video_thumb_file_id"])
                    if use_r2:
                        tkey = f"thumbnails/tg_{first_msg_id}_thumb.jpg"
                        thumb_url = upload_bytes_to_r2(settings, tkey, t_bytes, "image/jpeg")
                        r2_key = tkey
                    else:
                        thumb_url = t_dl_url
                except Exception:
                    pass

        if not video_urls and not photo_urls:
            continue

        # Generate FFmpeg thumbnail from first video frame if no photo/thumb accompanied the batch
        if not thumb_url and video_urls:
            frame_bytes = extract_video_frame(video_urls[0])
            if frame_bytes:
                if use_r2:
                    try:
                        digest = hashlib.sha256(video_urls[0].encode("utf-8")).hexdigest()[:16]
                        r2_key = f"thumbnails/tg_frame_{digest}.jpg"
                        thumb_url = upload_bytes_to_r2(settings, r2_key, frame_bytes, "image/jpeg")
                    except Exception:
                        thumb_url = ""
                if not thumb_url:
                    thumb_url = f"data:image/jpeg;base64,{base64.b64encode(frame_bytes).decode('ascii')}"

        parts = video_urls if video_urls else photo_urls
        default_title = (
            Path(first_vname).stem.replace("_", " ").strip()
            if first_vname
            else f"Telegram Inbox Video ({len(parts)} Part{'s' if len(parts) > 1 else ''})"
        )
        title = caption or default_title
        source_post_url = f"https://t.me/inbox/{first_msg_id}"

        try:
            sb_fetch(
                "automation_queue",
                "POST",
                {
                    "source_post_url": source_post_url,
                    "title": title[:200],
                    "thumbnail_url": thumb_url,
                    "r2_key": r2_key,
                    "video_parts": parts,
                    "upload_status": "pending",
                    "link_status": "pending",
                    "telegram_status": "pending",
                    "facebook_status": "pending",
                },
            )
            queued_count += 1
            _tg_log(
                "success",
                f"Telegram Inbox (@{sender_name}): queued '{title[:80]}' with {len(parts)} part(s) (Part 1..Part {len(parts)}).",
            )
            if chat_id:
                try:
                    _tg_api(
                        bot_token,
                        "sendMessage",
                        {
                            "chat_id": chat_id,
                            "text": f"Queued '{title[:60]}' ({len(parts)} part(s)) into AutoMode Video Queue.",
                        },
                    )
                except Exception:
                    pass
        except Exception as ins_exc:
            _tg_log("error", f"Telegram Inbox insert failed: {ins_exc}")

    _save_offset(max_update_id + 1)
    return queued_count


if __name__ == "__main__":
    count = asyncio.run(poll_telegram_inbox())
    print(f"[TG_INBOX] Queued {count} batch(es).", flush=True)
