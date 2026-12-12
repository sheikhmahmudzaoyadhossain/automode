"""
Telegram Bot Inbox Collector for AutoMode (Multi-Admin, Buffered /upload, '...' Block Parser)
Workflow:
  1. Reads approved admin usernames from `automation_settings.telegram_admin_usernames`
     (falling back to `telegram_admin_username` / 'aotoadder'). Ignores unauthorized senders.
  2. Buffers incoming videos, custom thumbnail photos, title/caption text, and '...'
     separator messages persistently in `worker/.tg_inbox_state.json` WITHOUT queuing yet.
  3. Supports commands from approved admins:
     - `/status`: Reports pending buffered messages and '...' blocks.
     - `/clear`: Clears pending un-queued buffered items.
     - `/upload` or `/push`: Splits buffered messages into blocks by '...', extracts custom
       thumbnail + title + Part 1..N videos, strictly skips duplicates (message_id /
       file_unique_id / block hash), uploads to R2 (or FFmpeg frame fallback), and inserts
       into `automation_queue`.
"""
import asyncio
import base64
import hashlib
import html
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from fb_page_photo_scraper import ENV, sb_fetch, upload_bytes_to_r2
from video_thumb_gen import extract_video_frame

OFFSET_FILE = WORKER_DIR / ".tg_offset.txt"
STATE_FILE = WORKER_DIR / ".tg_inbox_state.json"
TEMP_MEDIA_DIR = WORKER_DIR / "tmp_media"
BOT_API_MAX_BYTES = 19 * 1024 * 1024  # 19 MB; >19MB uses Telethon MTProto (up to 2 GB)

DEFAULT_WELCOME_TEMPLATE = (
    "Welcome to our community {mention}! Here we try to find everything for you so stay tuned and enjoy your content and don't forget to invite your friend.\n"
    "আমাদের কমিউনিটিতে আপনাকে স্বাগতম {mention}। এখানে আমরা আপনার জন্য প্রয়োজনীয় সবকিছু খুঁজে বের করার চেষ্টা করি, তাই আমাদের সাথেই থাকুন, কন্টেন্ট উপভোগ করুন এবং আপনার বন্ধুদেরও আমন্ত্রণ জানাতে ভুলবেন না।"
)
DEFAULT_BACKUP_TEMPLATE = (
    "📢 Join our Backup Group so you never miss updates:\n👉 {backup_link}"
)
_PENDING_TASKS: set[asyncio.Task] = set()


def _tg_log(level: str, message: str) -> None:
    print(f"[TG_INBOX] [{level.upper()}] {message}", flush=True)
    try:
        sb_fetch("automation_logs", "POST", {"stage": "TELEGRAM", "level": level, "message": message})
    except Exception:
        pass


def clean_inbox_title(raw_title: str) -> str:
    """Normalize Unicode fonts, replace external brands with DN Official, shorten long titles, or fallback to DN - Official."""
    title = unicodedata.normalize("NFKC", str(raw_title or "")).strip()
    if not title:
        return "DN - Official"

    title = re.sub(r"\bsociety\s*[\|\-–—•:]*\s*official\b", "DN Official", title, flags=re.IGNORECASE)
    title = re.sub(r"\bunic\s*society\b", "DN Official", title, flags=re.IGNORECASE)
    title = re.sub(r"\bunicsociety\d*\b", "DN Official", title, flags=re.IGNORECASE)
    title = re.sub(r"\bspicymms(?:\.com)?\b", "DN Official", title, flags=re.IGNORECASE)

    title = re.sub(r"https?://\S+", " ", title, flags=re.IGNORECASE)
    title = re.sub(r"\bt\.me/\S+", " ", title, flags=re.IGNORECASE)
    title = re.sub(r"(?:^|\s)@[a-z0-9_]{3,}", " ", title, flags=re.IGNORECASE)
    title = re.sub(r"\s+", " ", title).strip(" \t\r\n-–—|•»:.,")

    if len(title) > 72:
        first_clause = re.split(r"\s*[|—–\n]\s*", title)[0].strip()
        if 18 <= len(first_clause) <= 72:
            title = first_clause
        else:
            cut = title[:72]
            last_space = cut.rfind(" ")
            title = (cut[:last_space] if last_space >= 28 else cut).rstrip(" \t\r\n-–—|•»:.,").strip()

    alnum_count = sum(1 for ch in title if ch.isalnum())
    lower = title.lower()
    if alnum_count < 3 or re.fullmatch(
        r"(?:untitled|official\s*collection|video|post|blog[\s\-_]*post\d*|telegram\s*upload|video\s*part\s*[\d\-]+)",
        lower,
    ):
        return "DN - Official"

    return title


def _sanitize_url(url: str) -> str:
    """Mask Telegram bot token or query credentials before logging."""
    masked = re.sub(r"/bot[^/]+/", "/bot***/", url)
    return masked.split("?", 1)[0]


def _sanitize_ext(fpath: str, default_ext: str) -> str:
    ext = Path(fpath or "").suffix.lower()
    if re.fullmatch(r"\.[a-z0-9]{1,6}", ext):
        return ext
    return default_ext


def _tg_api(bot_token: str, method: str, params: dict | None = None) -> dict:
    url = f"https://api.telegram.org/bot{bot_token}/{method}"
    data = json.dumps(params).encode("utf-8") if params is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method="POST" if params is not None else "GET",
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:500]
        except Exception:
            pass
        raise RuntimeError(
            f"Telegram API {method} HTTP {exc.code} ({_sanitize_url(url)}): {body or exc.reason}"
        ) from exc


def _reply_tg(bot_token: str, chat_id: int | str | None, text: str) -> None:
    if not chat_id:
        return
    try:
        _tg_api(bot_token, "sendMessage", {"chat_id": chat_id, "text": text})
    except Exception:
        pass


def _download_tg_file(bot_token: str, file_id: str) -> tuple[bytes, str, str]:
    last_exc: Exception | None = None
    for attempt in range(1, 4):
        try:
            info = _tg_api(bot_token, "getFile", {"file_id": file_id})
            file_path = (info.get("result") or {}).get("file_path") or ""
            if not file_path:
                raise RuntimeError(f"Telegram getFile returned empty file_path for {file_id}")
            dl_url = f"https://api.telegram.org/file/bot{bot_token}/{file_path}"
            req = urllib.request.Request(dl_url, headers={"User-Agent": "AutoModeTG/1.0"})
            try:
                with urllib.request.urlopen(req, timeout=90) as resp:
                    payload = resp.read()
                return payload, file_path, dl_url
            except urllib.error.HTTPError as exc:
                body = ""
                try:
                    body = exc.read().decode("utf-8", errors="replace")[:500]
                except Exception:
                    pass
                raise RuntimeError(
                    f"Telegram file download HTTP {exc.code} ({_sanitize_url(dl_url)}): {body or exc.reason}"
                ) from exc
        except Exception as exc:
            last_exc = exc
            msg = str(exc).lower()
            # Do not waste retries if Telegram explicitly rejects file size (>20MB)
            if "file is too big" in msg:
                break
            if attempt < 3:
                time.sleep(1.5 * attempt)
    raise RuntimeError(str(last_exc) if last_exc else f"Telegram download failed for {file_id}")


def _upload_to_r2_with_retry(
    settings: dict,
    r2_key: str,
    payload: bytes,
    content_type: str,
    fallback_url: str,
    label: str,
    msg_id: int | str,
) -> tuple[str, bool]:
    """Upload bytes to R2 with retries; fall back to Telegram file URL on failure."""
    safe_ct = (content_type or "application/octet-stream").split(";")[0].strip() or "application/octet-stream"
    safe_key = re.sub(r"[^A-Za-z0-9._/-]", "_", r2_key.lstrip("/"))
    last_exc: Exception | None = None
    for attempt in range(1, 4):
        try:
            url = upload_bytes_to_r2(settings, safe_key, payload, safe_ct)
            return url, True
        except Exception as exc:
            last_exc = exc
            _tg_log(
                "warn",
                f"{label} R2 upload attempt {attempt}/3 failed (msg {msg_id}, key={safe_key}, ct={safe_ct}, bytes={len(payload)}): {exc}",
            )
            if attempt < 3:
                time.sleep(1.5 * attempt)

    _tg_log(
        "warn",
        f"{label} R2 upload failed after 3 attempts (msg {msg_id}); falling back to Telegram file URL. Last error: {last_exc}",
    )
    return fallback_url, False


def cleanup_old_temp_files(max_age_seconds: int = 3600) -> int:
    """Remove any orphaned temp/cache files older than max_age_seconds from VPS disk."""
    removed = 0
    now = time.time()
    for folder in (TEMP_MEDIA_DIR, WORKER_DIR / "downloads", WORKER_DIR / "cache"):
        if not folder.exists() or not folder.is_dir():
            continue
        for entry in folder.iterdir():
            if not entry.is_file():
                continue
            try:
                if now - entry.stat().st_mtime >= max_age_seconds:
                    entry.unlink(missing_ok=True)
                    removed += 1
            except Exception:
                pass
    if removed > 0:
        _tg_log("info", f"Cleaned up {removed} orphaned temp file(s) from VPS storage.")
    return removed


def _resolve_telethon_creds(settings: dict) -> tuple[int, str]:
    raw_id = (
        os.environ.get("TELEGRAM_API_ID")
        or ENV.get("TELEGRAM_API_ID")
        or str(settings.get("telegram_api_id") or "")
    ).strip()
    api_hash = (
        os.environ.get("TELEGRAM_API_HASH")
        or ENV.get("TELEGRAM_API_HASH")
        or str(settings.get("telegram_api_hash") or "")
    ).strip()
    if not raw_id or not api_hash:
        raise RuntimeError(
            "TELEGRAM_API_ID and TELEGRAM_API_HASH are required in .env to download videos > 19MB via Telethon MTProto."
        )
    try:
        api_id = int(raw_id)
    except ValueError as exc:
        raise RuntimeError(f"Invalid TELEGRAM_API_ID '{raw_id}': must be an integer.") from exc
    return api_id, api_hash


async def _download_via_telethon(
    bot_token: str,
    settings: dict,
    chat_id: int | str,
    message_id: int,
    dest_path: Path,
) -> Path:
    """Download large Telegram videos (up to 2 GB) via Telethon MTProto directly to disk."""
    from telethon import TelegramClient

    api_id, api_hash = _resolve_telethon_creds(settings)
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    session_path = str(WORKER_DIR / ".tg_telethon_bot")
    client = TelegramClient(session_path, api_id, api_hash)
    await client.start(bot_token=bot_token)
    try:
        peer = int(chat_id) if str(chat_id).lstrip("-").isdigit() else chat_id
        msg = await client.get_messages(peer, ids=int(message_id))
        if not msg or not msg.media:
            raise RuntimeError(
                f"Telethon could not find media on chat={chat_id}, message_id={message_id}."
            )
        downloaded = await client.download_media(msg, file=str(dest_path))
        if not downloaded or not Path(downloaded).exists():
            raise RuntimeError(
                f"Telethon download produced no file for message_id={message_id}."
            )
        return Path(downloaded)
    finally:
        await client.disconnect()


def _upload_file_to_r2_multipart(
    settings: dict,
    r2_key: str,
    local_path: Path,
    content_type: str = "video/mp4",
) -> str:
    """Stream/multipart-upload a local file to Cloudflare R2 using boto3 without exhausting RAM."""
    import boto3
    from boto3.s3.transfer import TransferConfig

    account_id = (os.environ.get("R2_ACCOUNT_ID") or ENV.get("R2_ACCOUNT_ID") or "").strip()
    env_endpoint = (
        os.environ.get("R2_ENDPOINT")
        or ENV.get("R2_ENDPOINT")
        or (f"https://{account_id}.r2.cloudflarestorage.com" if account_id else "")
    ).strip()
    endpoint = (settings.get("r2_endpoint") or env_endpoint).strip().rstrip("/")
    bucket = (
        settings.get("r2_bucket_name")
        or os.environ.get("R2_BUCKET_NAME")
        or ENV.get("R2_BUCKET_NAME")
        or ""
    ).strip().strip("/")
    access_key = (
        settings.get("r2_access_key_id")
        or os.environ.get("R2_ACCESS_KEY_ID")
        or ENV.get("R2_ACCESS_KEY_ID")
        or ""
    ).strip()
    secret_key = (
        settings.get("r2_secret_access_key")
        or os.environ.get("R2_SECRET_ACCESS_KEY")
        or ENV.get("R2_SECRET_ACCESS_KEY")
        or ""
    ).strip()
    public_url = (
        settings.get("r2_public_url")
        or os.environ.get("R2_PUBLIC_URL")
        or ENV.get("R2_PUBLIC_URL")
        or ""
    ).strip().rstrip("/")

    if not all([endpoint, bucket, access_key, secret_key, public_url]):
        raise RuntimeError("Cloudflare R2 credentials are incomplete in automation_settings or .env.")

    clean_key = re.sub(r"[^A-Za-z0-9._/-]", "_", r2_key.lstrip("/"))
    clean_ct = (content_type or "video/mp4").split(";")[0].strip() or "video/mp4"

    s3 = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="auto",
    )
    transfer_cfg = TransferConfig(
        multipart_threshold=8 * 1024 * 1024,
        multipart_chunksize=8 * 1024 * 1024,
        max_concurrency=4,
    )
    s3.upload_file(
        str(local_path),
        bucket,
        clean_key,
        ExtraArgs={"ContentType": clean_ct, "CacheControl": "public, max-age=31536000"},
        Config=transfer_cfg,
    )
    return f"{public_url}/{clean_key}"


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


def _load_state() -> dict:
    default_state = {
        "buffer": [],
        "file_to_queue_url": {},
        "block_to_queue_url": {},
    }
    if not STATE_FILE.exists():
        return default_state
    try:
        data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return default_state
        return {
            "buffer": list(data.get("buffer") or []),
            "file_to_queue_url": dict(data.get("file_to_queue_url") or {}),
            "block_to_queue_url": dict(data.get("block_to_queue_url") or {}),
            "backup_tracking": dict(data.get("backup_tracking") or {}),
        }
    except Exception:
        return default_state


def _save_state(state: dict) -> None:
    file_map = dict(state.get("file_to_queue_url") or {})
    block_map = dict(state.get("block_to_queue_url") or {})
    if len(file_map) > 2000:
        file_map = dict(list(file_map.items())[-2000:])
    if len(block_map) > 2000:
        block_map = dict(list(block_map.items())[-2000:])
    trimmed = {
        "buffer": state.get("buffer", []),
        "file_to_queue_url": file_map,
        "block_to_queue_url": block_map,
        "backup_tracking": dict(state.get("backup_tracking") or {}),
    }
    STATE_FILE.write_text(json.dumps(trimmed, ensure_ascii=False, indent=2), encoding="utf-8")


def _fetch_active_queue_index() -> tuple[set[str], set[str]]:
    """Fetch current automation_queue rows as the sole source of truth for duplicate checks."""
    active_urls: set[str] = set()
    active_titles: set[str] = set()
    offset = 0
    limit = 1000
    while True:
        rows = sb_fetch(
            f"automation_queue?select=source_post_url,title&limit={limit}&offset={offset}"
        ) or []
        for r in rows:
            u = (r.get("source_post_url") or "").strip()
            if u:
                active_urls.add(u)
            t = (r.get("title") or "").strip().lower()
            if (
                t
                and t not in ("telegram upload", "dn - official", "dn official")
                and not t.startswith("video part ")
            ):
                active_titles.add(t)
        if len(rows) < limit:
            break
        offset += limit
    return active_urls, active_titles


def _parse_allowed_admins(settings: dict) -> set[str]:
    raw_admins = settings.get("telegram_admin_usernames")
    allowed: set[str] = set()
    if isinstance(raw_admins, list):
        for u in raw_admins:
            cleaned = str(u).strip().lstrip("@").lower()
            if cleaned:
                allowed.add(cleaned)
    if not allowed:
        fallback = (settings.get("telegram_admin_username") or "aotoadder").strip().lstrip("@").lower()
        if fallback:
            allowed.add(fallback)
    return allowed


def _normalize_msg(msg: dict, sender: str) -> dict | None:
    msg_id = msg.get("message_id")
    if msg_id is None:
        return None
    chat_id = (msg.get("chat") or {}).get("id")
    text = (msg.get("text") or "").strip()
    caption = (msg.get("caption") or "").strip()

    vid = msg.get("video") or msg.get("animation")
    doc = msg.get("document")
    if not vid and doc and str(doc.get("mime_type") or "").lower().startswith("video/"):
        vid = doc

    photos = msg.get("photo") or []
    best_photo = photos[-1] if isinstance(photos, list) and photos else None
    photo_mime = "image/jpeg"
    if not best_photo and doc and str(doc.get("mime_type") or "").lower().startswith("image/"):
        best_photo = doc
        photo_mime = doc.get("mime_type") or "image/jpeg"

    if not text and not caption and not vid and not best_photo:
        return None

    thumb_obj = (vid or {}).get("thumbnail") or (vid or {}).get("thumb")
    return {
        "message_id": int(msg_id),
        "chat_id": chat_id,
        "sender": sender,
        "text": text,
        "caption": caption,
        "video_file_id": (vid or {}).get("file_id"),
        "video_file_size": int((vid or {}).get("file_size") or 0),
        "video_unique_id": (vid or {}).get("file_unique_id") or "",
        "video_name": (vid or {}).get("file_name") or "",
        "video_mime": (vid or {}).get("mime_type") or "video/mp4",
        "video_thumb_file_id": (thumb_obj or {}).get("file_id"),
        "photo_file_id": (best_photo or {}).get("file_id"),
        "photo_unique_id": (best_photo or {}).get("file_unique_id") or "",
        "photo_mime": photo_mime,
    }


def _split_into_blocks(items: list[dict]) -> list[list[dict]]:
    """Split sorted buffered items into blocks separated by '...' messages."""
    blocks: list[list[dict]] = []
    current: list[dict] = []
    for item in items:
        if item.get("text", "").strip() == "...":
            if current:
                blocks.append(current)
                current = []
            continue
        current.append(item)
    if current:
        blocks.append(current)
    return blocks


async def _process_upload_blocks(
    bot_token: str,
    settings: dict,
    state: dict,
    up_to_msg_id: int | None,
    reply_chat_id: int | str | None,
    admin_sender: str,
) -> int:
    buffered = sorted(state["buffer"], key=lambda m: int(m["message_id"]))
    if up_to_msg_id is not None:
        to_process = [m for m in buffered if int(m["message_id"]) < up_to_msg_id]
        remaining = [m for m in buffered if int(m["message_id"]) >= up_to_msg_id]
    else:
        to_process = buffered
        remaining = []

    if not to_process:
        _reply_tg(bot_token, reply_chat_id, "No pending buffered items to upload. Send videos/photos/titles (separated by '...'), then send /upload.")
        return 0

    blocks = _split_into_blocks(to_process)
    file_to_url = dict(state.get("file_to_queue_url") or {})
    block_to_url = dict(state.get("block_to_queue_url") or {})
    active_urls, active_titles = _fetch_active_queue_index()

    use_r2 = bool(settings.get("r2_enabled") and settings.get("r2_endpoint"))
    queued_count = 0
    skipped_dups = 0

    for block in blocks:
        # Skip ONLY media files whose linked automation_queue row still exists in automation_queue
        fresh_items: list[dict] = []
        block_has_dup = False
        for m in block:
            vuid = m.get("video_unique_id") or ""
            puid = m.get("photo_unique_id") or ""
            v_linked = file_to_url.get(vuid, "") if vuid else ""
            p_linked = file_to_url.get(puid, "") if puid else ""
            if (v_linked and v_linked in active_urls) or (p_linked and p_linked in active_urls):
                block_has_dup = True
                continue
            fresh_items.append(m)

        if not fresh_items:
            if block_has_dup:
                skipped_dups += 1
            continue

        video_items = [m for m in fresh_items if m.get("video_file_id")]
        photo_items = [m for m in fresh_items if m.get("photo_file_id")]
        if not video_items and not photo_items:
            continue

        # Ignore captions on video/forwarded video messages; use only custom thumbnail caption or standalone text
        photo_captions = [
            (m.get("caption") or "").strip()
            for m in photo_items
            if (m.get("caption") or "").strip()
        ]
        standalone_texts = [
            (m.get("text") or "").strip()
            for m in fresh_items
            if not m.get("video_file_id")
            and not m.get("photo_file_id")
            and (m.get("text") or "").strip()
            and (m.get("text") or "").strip() != "..."
            and not (m.get("text") or "").strip().startswith("/")
        ]
        title_parts = photo_captions if photo_captions else standalone_texts
        raw_title = " — ".join(dict.fromkeys(title_parts)) if title_parts else ""
        title = clean_inbox_title(raw_title)

        file_uids = sorted(
            [m.get("video_unique_id") or str(m["message_id"]) for m in video_items]
            + [m.get("photo_unique_id") or "" for m in photo_items]
        )
        block_sig = hashlib.sha256(
            json.dumps({"files": file_uids, "title": title}, sort_keys=True).encode("utf-8")
        ).hexdigest()[:24]

        if block_to_url.get(block_sig, "") in active_urls:
            skipped_dups += 1
            continue

        norm_title = title.strip().lower()
        if norm_title not in ("dn - official", "dn official") and norm_title in active_titles:
            skipped_dups += 1
            continue

        first_msg_id = fresh_items[0]["message_id"]
        source_post_url = f"https://t.me/inbox/{first_msg_id}"

        # Skip if source_post_url currently exists in automation_queue
        if source_post_url in active_urls:
            skipped_dups += 1
            continue

        thumb_url = ""
        r2_key = None
        thumb_photo_msg_id: int | None = None
        if photo_items:
            captioned = next((pm for pm in photo_items if (pm.get("caption") or "").strip()), None)
            thumb_photo_msg_id = int((captioned or photo_items[0])["message_id"])

        media_url_by_msg_id: dict[int, str] = {}
        video_urls: list[str] = []

        # 1. Download & upload EVERY photo/image in the block (dedicated thumbnail + any extra photos)
        for pidx, pm in enumerate(photo_items, start=1):
            try:
                p_bytes, fpath, p_dl = _download_tg_file(bot_token, pm["photo_file_id"])
            except Exception as p_exc:
                _tg_log("warn", f"Photo {pidx} download warning (msg {pm['message_id']}): {p_exc}")
                continue
            pm_mime = (pm.get("photo_mime") or "image/jpeg").split(";")[0].strip() or "image/jpeg"
            if use_r2:
                ext = _sanitize_ext(fpath, ".jpg")
                pkey = f"thumbnails/tg_{first_msg_id}_img{pidx}{ext}"
                p_url, uploaded = _upload_to_r2_with_retry(
                    settings, pkey, p_bytes, pm_mime, p_dl, f"Photo {pidx}", pm["message_id"]
                )
            else:
                pkey = None
                p_url, uploaded = p_dl, False

            media_url_by_msg_id[int(pm["message_id"])] = p_url
            if int(pm["message_id"]) == thumb_photo_msg_id or not thumb_url:
                thumb_url = p_url
                if uploaded and pkey:
                    r2_key = pkey

        # 2. Multi-part videos in ascending message_id order (Part 1, Part 2, Part 3...)
        for vidx, vm in enumerate(video_items, start=1):
            if not use_r2:
                err_msg = f"Video Part {vidx} skipped (msg {vm['message_id']}): R2 storage is disabled."
                _tg_log("error", err_msg)
                continue

            file_size = int(vm.get("video_file_size") or 0)
            ext = _sanitize_ext(vm.get("video_name") or "", ".mp4")
            TEMP_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
            local_tmp_path: Path | None = TEMP_MEDIA_DIR / f"tg_{first_msg_id}_part{vidx}_{int(time.time())}{ext}"
            video_mime = vm.get("video_mime") or "video/mp4"

            try:
                downloaded_via_bot = False
                if 0 < file_size <= BOT_API_MAX_BYTES:
                    try:
                        v_bytes, fpath, _v_dl = _download_tg_file(bot_token, vm["video_file_id"])
                        ext = _sanitize_ext(fpath, ext)
                        local_tmp_path = TEMP_MEDIA_DIR / f"tg_{first_msg_id}_part{vidx}_{int(time.time())}{ext}"
                        local_tmp_path.write_bytes(v_bytes)
                        downloaded_via_bot = True
                    except Exception as bot_exc:
                        if "file is too big" not in str(bot_exc).lower():
                            _tg_log("warn", f"Bot API download failed for Part {vidx}, trying Telethon MTProto: {bot_exc}")

                if not downloaded_via_bot:
                    _tg_log(
                        "info",
                        f"Video Part {vidx} (msg {vm['message_id']}, {file_size / (1024 * 1024):.1f} MB) using Telethon MTProto (up to 2 GB)...",
                    )
                    local_tmp_path = await _download_via_telethon(
                        bot_token=bot_token,
                        settings=settings,
                        chat_id=vm["chat_id"],
                        message_id=vm["message_id"],
                        dest_path=local_tmp_path,
                    )
                    ext = _sanitize_ext(local_tmp_path.name, ext)

                vkey = f"inbox-videos/tg_{first_msg_id}_part{vidx}{ext}"
                v_url = ""
                last_r2_exc: Exception | None = None
                for attempt in range(1, 4):
                    try:
                        v_url = _upload_file_to_r2_multipart(settings, vkey, local_tmp_path, video_mime)
                        break
                    except Exception as r2_exc:
                        last_r2_exc = r2_exc
                        _tg_log("warn", f"Video Part {vidx} multipart R2 upload attempt {attempt}/3 failed: {r2_exc}")
                        if attempt < 3:
                            time.sleep(1.5 * attempt)

                if not v_url:
                    raise RuntimeError(f"Multipart R2 upload failed after 3 attempts: {last_r2_exc}")

                video_urls.append(v_url)
                media_url_by_msg_id[int(vm["message_id"])] = v_url
            except Exception as v_exc:
                err_msg = f"Video Part {vidx} skipped (msg {vm['message_id']}): {v_exc}"
                _tg_log("error", err_msg)
                _reply_tg(bot_token, reply_chat_id, f"⚠️ {err_msg}")
                continue
            finally:
                if local_tmp_path and local_tmp_path.exists():
                    try:
                        local_tmp_path.unlink(missing_ok=True)
                    except Exception:
                        pass

            if not thumb_url and vm.get("video_thumb_file_id"):
                try:
                    t_bytes, _fp, t_dl = _download_tg_file(bot_token, vm["video_thumb_file_id"])
                    if use_r2:
                        tkey = f"thumbnails/tg_{first_msg_id}_vthumb.jpg"
                        thumb_url, uploaded_t = _upload_to_r2_with_retry(
                            settings, tkey, t_bytes, "image/jpeg", t_dl, f"Video Part {vidx} thumb", vm["message_id"]
                        )
                        if uploaded_t:
                            r2_key = tkey
                    else:
                        thumb_url = t_dl
                except Exception:
                    pass

        # Include all video parts AND all extra photos in ascending message_id order
        parts: list[str] = []
        for m in fresh_items:
            mid = int(m["message_id"])
            if mid not in media_url_by_msg_id:
                continue
            if video_items and thumb_photo_msg_id is not None and mid == thumb_photo_msg_id:
                continue
            parts.append(media_url_by_msg_id[mid])
        part_count = len(parts)
        if not parts:
            continue

        # 3. FFmpeg frame fallback ONLY if no custom thumbnail photo or video thumb was provided
        if not thumb_url and video_urls:
            playable_video = next((u for u in video_urls if u.startswith("http")), "")
            frame_bytes = extract_video_frame(playable_video) if playable_video else None
            if frame_bytes:
                if use_r2:
                    try:
                        digest = hashlib.sha256(playable_video.encode("utf-8")).hexdigest()[:16]
                        r2_key = f"thumbnails/tg_frame_{digest}.jpg"
                        thumb_url = upload_bytes_to_r2(settings, r2_key, frame_bytes, "image/jpeg")
                    except Exception:
                        thumb_url = ""
                if not thumb_url:
                    thumb_url = f"data:image/jpeg;base64,{base64.b64encode(frame_bytes).decode('ascii')}"

        try:
            queue_payload = {
                "source_post_url": source_post_url,
                "title": title,
                "thumbnail_url": thumb_url,
                "r2_key": r2_key,
                "category": "Telegram",
                "video_parts": parts,
                "upload_status": "pending",
                "link_status": "pending",
                "telegram_status": "pending",
                "facebook_status": "pending",
            }
            try:
                sb_fetch("automation_queue", "POST", queue_payload)
            except Exception as col_exc:
                # Backward compatibility if automation_queue.category column has not been migrated yet
                if "category" in str(col_exc).lower():
                    fallback_payload = dict(queue_payload)
                    fallback_payload.pop("category", None)
                    sb_fetch("automation_queue", "POST", fallback_payload)
                else:
                    raise
            queued_count += 1
            active_urls.add(source_post_url)
            if (
                norm_title
                and norm_title not in ("telegram upload", "dn - official", "dn official")
                and not norm_title.startswith("video part ")
            ):
                active_titles.add(norm_title)
            for m in fresh_items:
                if m.get("video_unique_id"):
                    file_to_url[m["video_unique_id"]] = source_post_url
                if m.get("photo_unique_id"):
                    file_to_url[m["photo_unique_id"]] = source_post_url
            block_to_url[block_sig] = source_post_url
            _tg_log(
                "success",
                f"Telegram Inbox (@{admin_sender}): queued '{title[:70]}' ({len(parts)}/{part_count} part(s), Part 1..Part {len(parts)}).",
            )
        except Exception as ins_exc:
            _tg_log("error", f"Telegram Inbox insert failed for '{title[:50]}': {ins_exc}")

    # Remove processed items from buffer and persist active queue link state
    state["buffer"] = remaining
    state["file_to_queue_url"] = file_to_url
    state["block_to_queue_url"] = block_to_url
    _save_state(state)

    summary = f"Queued {queued_count} new video block(s) into AutoMode Video Queue."
    if skipped_dups > 0:
        summary += f" Skipped {skipped_dups} duplicate/already-queued item(s)."
    _reply_tg(bot_token, reply_chat_id, summary)
    return queued_count


async def _delayed_delete_message(
    bot_token: str, chat_id: int | str, message_id: int, delay_seconds: int
) -> None:
    try:
        await asyncio.sleep(max(int(delay_seconds), 1))
        _tg_api(bot_token, "deleteMessage", {"chat_id": chat_id, "message_id": message_id})
    except Exception as exc:
        if "message to delete not found" not in str(exc).lower():
            _tg_log("warn", f"Auto-delete welcome message failed (chat={chat_id}, msg={message_id}): {exc}")


def _schedule_welcome_delete(bot_token: str, chat_id: int | str, message_id: int, delay_seconds: int) -> None:
    task = asyncio.create_task(_delayed_delete_message(bot_token, chat_id, message_id, delay_seconds))
    _PENDING_TASKS.add(task)
    task.add_done_callback(_PENDING_TASKS.discard)


async def maybe_post_backup_group_notice(settings: dict) -> None:
    """Post backup group link on schedule, unpin/delete previous post, and pin the new post."""
    if not settings or not bool(settings.get("tg_backup_enabled")):
        return
    backup_url = (
        settings.get("tg_backup_group_url") or settings.get("backup_group_url") or ""
    ).strip()
    if not backup_url:
        return
    bot_token = (settings.get("telegram_bot_token") or os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()
    chat_id = (settings.get("telegram_chat_id") or os.environ.get("TELEGRAM_CHAT_ID") or "@dekhbinaki").strip()
    if not bot_token or not chat_id:
        return

    interval_hours = max(int(settings.get("tg_backup_interval_hours") or 24), 1)
    state = _load_state()
    tracking = dict(state.get("backup_tracking") or {})
    last_posted_raw = settings.get("last_backup_posted_at") or tracking.get("last_backup_posted_at")
    prev_msg_id_raw = settings.get("last_backup_message_id") or tracking.get("last_backup_message_id")

    now_utc = datetime.now(timezone.utc)
    if last_posted_raw:
        try:
            last_dt = datetime.fromisoformat(str(last_posted_raw).strip().replace("Z", "+00:00"))
            if last_dt.tzinfo is None:
                last_dt = last_dt.replace(tzinfo=timezone.utc)
            if (now_utc - last_dt.astimezone(timezone.utc)).total_seconds() < interval_hours * 3600:
                return
        except Exception:
            pass

    template = (settings.get("tg_backup_message") or DEFAULT_BACKUP_TEMPLATE).strip() or DEFAULT_BACKUP_TEMPLATE
    msg_text = (
        template.replace("{backup_link}", backup_url)
        .replace("{link}", backup_url)
        .replace("{group_link}", backup_url)
    )

    try:
        sent = _tg_api(
            bot_token,
            "sendMessage",
            {"chat_id": chat_id, "text": msg_text, "disable_web_page_preview": False},
        )
        new_msg_id = (sent.get("result") or {}).get("message_id")
    except Exception as send_exc:
        _tg_log("error", f"Backup group post failed ({chat_id}): {send_exc}")
        return

    if prev_msg_id_raw:
        try:
            prev_mid = int(str(prev_msg_id_raw).strip())
            try:
                _tg_api(bot_token, "unpinChatMessage", {"chat_id": chat_id, "message_id": prev_mid})
            except Exception as unpin_exc:
                _tg_log("warn", f"Previous backup unpin note (msg={prev_mid}): {unpin_exc}")
            try:
                _tg_api(bot_token, "deleteMessage", {"chat_id": chat_id, "message_id": prev_mid})
            except Exception as del_exc:
                _tg_log("warn", f"Previous backup delete note (msg={prev_mid}): {del_exc}")
        except Exception:
            pass

    if new_msg_id:
        try:
            _tg_api(
                bot_token,
                "pinChatMessage",
                {"chat_id": chat_id, "message_id": int(new_msg_id), "disable_notification": True},
            )
        except Exception as pin_exc:
            _tg_log("warn", f"Backup message pin warning (msg={new_msg_id}): {pin_exc}")

    now_iso = now_utc.isoformat()
    new_mid_str = str(new_msg_id or "")
    state["backup_tracking"] = {
        "last_backup_posted_at": now_iso,
        "last_backup_message_id": new_mid_str,
    }
    _save_state(state)
    try:
        sb_fetch(
            "automation_settings?id=eq.1",
            "PATCH",
            {"last_backup_posted_at": now_iso, "last_backup_message_id": new_mid_str},
        )
    except Exception:
        pass
    _tg_log("success", f"Posted & pinned backup group notice in {chat_id} (msg_id={new_mid_str}).")


async def poll_telegram_inbox() -> int:
    cleanup_old_temp_files(3600)
    rows = sb_fetch("automation_settings?id=eq.1&select=*&limit=1") or []
    settings = rows[0] if rows else {}
    bot_token = (settings.get("telegram_bot_token") or os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()
    if not bot_token:
        return 0

    allowed_admins = _parse_allowed_admins(settings)
    offset = _load_offset(settings)

    res = _tg_api(
        bot_token,
        "getUpdates",
        {"offset": offset, "timeout": 1, "allowed_updates": ["message"]},
    )
    updates = res.get("result") or []
    if not updates:
        return 0

    # Brief 1.5s settle window so consecutive album/text parts arrive together
    await asyncio.sleep(1.5)
    res2 = _tg_api(
        bot_token,
        "getUpdates",
        {"offset": offset, "timeout": 1, "allowed_updates": ["message"]},
    )
    updates = res2.get("result") or updates
    max_update_id = max(int(u["update_id"]) for u in updates)

    state = _load_state()
    buffered_ids = {int(m["message_id"]) for m in state["buffer"]}

    commands_to_run: list[tuple[str, int, int | str | None, str]] = []

    for u in sorted(updates, key=lambda x: int(x.get("update_id") or 0)):
        msg = u.get("message") or {}
        if not msg:
            continue

        # Auto-delete group join service notifications and send configurable welcome message
        if msg.get("new_chat_members") or msg.get("new_chat_member"):
            join_chat_id = (msg.get("chat") or {}).get("id")
            join_msg_id = msg.get("message_id")
            if join_chat_id and join_msg_id:
                try:
                    _tg_api(
                        bot_token,
                        "deleteMessage",
                        {"chat_id": join_chat_id, "message_id": join_msg_id},
                    )
                    _tg_log(
                        "info",
                        f"Deleted Telegram group join notification (chat={join_chat_id}, msg={join_msg_id}).",
                    )
                except Exception as del_exc:
                    _tg_log(
                        "warn",
                        f"Could not delete group join notification (chat={join_chat_id}, msg={join_msg_id}): {del_exc}",
                    )

            if join_chat_id and settings.get("tg_welcome_enabled", True) is not False:
                joined_list = msg.get("new_chat_members") or (
                    [msg["new_chat_member"]] if msg.get("new_chat_member") else []
                )
                human_members = [m for m in joined_list if isinstance(m, dict) and not m.get("is_bot")]
                welcome_tpl = (
                    (settings.get("tg_welcome_message") or DEFAULT_WELCOME_TEMPLATE).strip()
                    or DEFAULT_WELCOME_TEMPLATE
                )
                del_delay = max(int(settings.get("tg_welcome_delete_seconds") or 10), 3)
                for member in human_members:
                    uid = member.get("id")
                    first_name = (member.get("first_name") or "Friend").strip()
                    uname_raw = (member.get("username") or "").strip().lstrip("@")
                    uname_tag = f"@{uname_raw}" if uname_raw else html.escape(first_name)
                    mention_tag = (
                        f'<a href="tg://user?id={uid}">{html.escape(first_name)}</a>'
                        if uid
                        else uname_tag
                    )
                    welcome_body = (
                        welcome_tpl.replace("{mention}", mention_tag)
                        .replace("{username}", uname_tag)
                        .replace("{first_name}", html.escape(first_name))
                    )
                    try:
                        sent_w = _tg_api(
                            bot_token,
                            "sendMessage",
                            {
                                "chat_id": join_chat_id,
                                "text": welcome_body,
                                "parse_mode": "HTML",
                                "disable_web_page_preview": True,
                            },
                        )
                        w_mid = (sent_w.get("result") or {}).get("message_id")
                        if w_mid:
                            _schedule_welcome_delete(bot_token, join_chat_id, int(w_mid), del_delay)
                    except Exception as w_exc:
                        _tg_log("warn", f"Welcome message send failed (chat={join_chat_id}): {w_exc}")
            continue

        sender = ((msg.get("from") or {}).get("username") or "").strip().lstrip("@").lower()
        if not sender or sender not in allowed_admins:
            _tg_log(
                "warn",
                f"Ignored Telegram inbox message from unauthorized sender @{sender or 'unknown'} (allowed: {', '.join('@' + a for a in sorted(allowed_admins))}).",
            )
            continue

        norm = _normalize_msg(msg, sender)
        if not norm:
            continue

        text = norm["text"]
        cmd = text.split()[0].split("@")[0].lower() if text.startswith("/") else ""
        if cmd in ("/upload", "/push", "/status", "/clear"):
            commands_to_run.append((cmd, norm["message_id"], norm["chat_id"], sender))
            continue

        mid = int(norm["message_id"])
        if mid in buffered_ids:
            continue

        state["buffer"].append(norm)
        buffered_ids.add(mid)

    _save_state(state)

    queued_total = 0
    for cmd, cmd_msg_id, chat_id, sender in commands_to_run:
        if cmd == "/status":
            pending = [m for m in state["buffer"] if int(m["message_id"]) < cmd_msg_id]
            blocks = _split_into_blocks(sorted(pending, key=lambda x: int(x["message_id"])))
            _reply_tg(
                bot_token,
                chat_id,
                f"Inbox Buffer: {len(pending)} pending message(s) across {len(blocks)} '...' block(s). Send /upload to queue them.",
            )
        elif cmd == "/clear":
            before = len(state["buffer"])
            state["buffer"] = [m for m in state["buffer"] if int(m["message_id"]) >= cmd_msg_id]
            _save_state(state)
            _reply_tg(bot_token, chat_id, f"Cleared {before - len(state['buffer'])} pending buffered item(s).")
            _tg_log("info", f"Telegram Inbox (@{sender}): cleared buffer via /clear.")
        elif cmd in ("/upload", "/push"):
            queued_total += await _process_upload_blocks(
                bot_token=bot_token,
                settings=settings,
                state=state,
                up_to_msg_id=cmd_msg_id,
                reply_chat_id=chat_id,
                admin_sender=sender,
            )

    _save_offset(max_update_id + 1)
    return queued_total


if __name__ == "__main__":
    count = asyncio.run(poll_telegram_inbox())
    print(f"[TG_INBOX] Queued {count} block(s).", flush=True)
