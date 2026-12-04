"""
Two-Way Sync for Safe Photos Folder (Dashboard <-> R2/Supabase <-> local safe_photos/)
- Preserves UTF-8 / Bangla filenames (e.g. ছবি 1 - ভার্সন 1.jpg)
- Tracks .sync_state.json so additions and deletions in either direction stay in sync.

Run:
  python worker/sync_safe_photos.py          # One-shot two-way sync
  python worker/sync_safe_photos.py --watch  # Continuous 15s sync loop
"""
import datetime
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from fb_page_photo_scraper import _get_signature_key, sb_fetch, upload_bytes_to_r2
from reel_maker import BASE_DIR

SAFE_PHOTOS_ROOT = BASE_DIR / "safe_photos"
SYNC_STATE_FILE = SAFE_PHOTOS_ROOT / ".sync_state.json"
ALLOWED_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def _r2_key_for_filename(filename: str) -> str:
    ext = Path(filename).suffix.lower().lstrip(".") or "jpg"
    digest = hashlib.sha256(filename.encode("utf-8")).hexdigest()[:20]
    return f"safe-photos-sync/{digest}.{ext}"


def _content_type_for_ext(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if ext == ".png":
        return "image/png"
    if ext == ".webp":
        return "image/webp"
    return "image/jpeg"


def delete_from_r2(settings: dict, r2_key: str) -> None:
    account_id = (os.environ.get("R2_ACCOUNT_ID") or "").strip()
    env_endpoint = (
        os.environ.get("R2_ENDPOINT")
        or (f"https://{account_id}.r2.cloudflarestorage.com" if account_id else "")
    ).strip()
    endpoint = (settings.get("r2_endpoint") or env_endpoint).strip().rstrip("/")
    bucket = (settings.get("r2_bucket_name") or os.environ.get("R2_BUCKET_NAME") or "").strip().strip("/")
    access_key = (settings.get("r2_access_key_id") or os.environ.get("R2_ACCESS_KEY_ID") or "").strip()
    secret_key = (settings.get("r2_secret_access_key") or os.environ.get("R2_SECRET_ACCESS_KEY") or "").strip()
    if not all([endpoint, bucket, access_key, secret_key, r2_key]):
        return

    clean_key = r2_key.lstrip("/")
    target_url = f"{endpoint}/{bucket}/{clean_key}"
    parsed = urllib.parse.urlparse(target_url)
    host = parsed.netloc
    canonical_uri = urllib.parse.quote(parsed.path, safe="/-_.~")

    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    payload_hash = hashlib.sha256(b"").hexdigest()

    canonical_headers = f"host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
    signed_headers = "host;x-amz-content-sha256;x-amz-date"
    canonical_request = f"DELETE\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

    credential_scope = f"{date_stamp}/auto/s3/aws4_request"
    string_to_sign = (
        f"AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n"
        f"{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"
    )
    signing_key = _get_signature_key(secret_key, date_stamp, "auto", "s3")
    signature = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    auth_header = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    req = urllib.request.Request(
        target_url,
        method="DELETE",
        headers={
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
            "Authorization": auth_header,
        },
    )
    with urllib.request.urlopen(req, timeout=20):
        pass


def _load_prev_synced() -> set[str]:
    if not SYNC_STATE_FILE.exists():
        return set()
    try:
        data = json.loads(SYNC_STATE_FILE.read_text(encoding="utf-8"))
        return set(data.get("synced") or [])
    except Exception:
        return set()


def _save_prev_synced(names: set[str]) -> None:
    SAFE_PHOTOS_ROOT.mkdir(parents=True, exist_ok=True)
    SYNC_STATE_FILE.write_text(
        json.dumps({"synced": sorted(names)}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def sync_safe_photos() -> dict[str, int]:
    """Perform a two-way sync between local safe_photos/ and R2 + safe_photos_sync."""
    SAFE_PHOTOS_ROOT.mkdir(parents=True, exist_ok=True)
    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1") or []
    if not settings_rows:
        raise RuntimeError("automation_settings (id=1) not found.")
    settings = settings_rows[0]

    remote_rows = sb_fetch("safe_photos_sync?select=id,filename,r2_url,r2_key,file_size") or []
    remote_map = {r["filename"]: r for r in remote_rows if r.get("filename")}
    local_map = {
        p.name: p
        for p in SAFE_PHOTOS_ROOT.iterdir()
        if p.is_file() and p.suffix.lower() in ALLOWED_EXTS
    }
    prev_synced = _load_prev_synced()

    stats = {"downloaded": 0, "uploaded": 0, "deleted_local": 0, "deleted_remote": 0}
    all_names = set(remote_map.keys()) | set(local_map.keys())
    next_synced: set[str] = set()

    for name in sorted(all_names):
        in_remote = name in remote_map
        in_local = name in local_map
        was_synced = name in prev_synced

        if in_remote and in_local:
            next_synced.add(name)
            continue

        if in_remote and not in_local:
            if was_synced:
                # Deleted locally -> delete from R2 and Supabase
                row = remote_map[name]
                try:
                    delete_from_r2(settings, row["r2_key"])
                    sb_fetch(f"safe_photos_sync?id=eq.{row['id']}", "DELETE")
                    stats["deleted_remote"] += 1
                    print(f"[SYNC] Deleted remote: {name}", flush=True)
                except Exception as exc:
                    print(f"[SYNC] Remote delete warning ({name}): {exc}", flush=True)
                    next_synced.add(name)
            else:
                # Added in Dashboard -> download to local safe_photos/
                row = remote_map[name]
                try:
                    req = urllib.request.Request(row["r2_url"], headers={"User-Agent": "Mozilla/5.0"})
                    with urllib.request.urlopen(req, timeout=25) as resp:
                        (SAFE_PHOTOS_ROOT / name).write_bytes(resp.read())
                    next_synced.add(name)
                    stats["downloaded"] += 1
                    print(f"[SYNC] Downloaded to safe_photos/: {name}", flush=True)
                except Exception as exc:
                    print(f"[SYNC] Download warning ({name}): {exc}", flush=True)

        elif in_local and not in_remote:
            if was_synced:
                # Deleted in Dashboard -> delete local file
                try:
                    local_map[name].unlink()
                    stats["deleted_local"] += 1
                    print(f"[SYNC] Removed local file: {name}", flush=True)
                except Exception as exc:
                    print(f"[SYNC] Local delete warning ({name}): {exc}", flush=True)
                    next_synced.add(name)
            else:
                # Added locally -> upload to R2 and upsert into safe_photos_sync
                fpath = local_map[name]
                try:
                    raw_bytes = fpath.read_bytes()
                    r2_key = _r2_key_for_filename(name)
                    r2_url = upload_bytes_to_r2(settings, r2_key, raw_bytes, _content_type_for_ext(name))
                    sb_fetch(
                        "safe_photos_sync?on_conflict=filename",
                        "POST",
                        {
                            "filename": name,
                            "r2_url": r2_url,
                            "r2_key": r2_key,
                            "file_size": len(raw_bytes),
                        },
                    )
                    next_synced.add(name)
                    stats["uploaded"] += 1
                    print(f"[SYNC] Uploaded local file to R2: {name}", flush=True)
                except Exception as exc:
                    print(f"[SYNC] Upload warning ({name}): {exc}", flush=True)

    _save_prev_synced(next_synced)
    return stats


if __name__ == "__main__":
    if "--watch" in sys.argv:
        print("[SYNC] Watching safe_photos/ <-> R2/Supabase every 15s...", flush=True)
        while True:
            try:
                sync_safe_photos()
            except Exception as e:
                print(f"[SYNC] Watch error: {e}", flush=True)
            time.sleep(15)
    else:
        res = sync_safe_photos()
        print("[SYNC] Complete:", res, flush=True)
