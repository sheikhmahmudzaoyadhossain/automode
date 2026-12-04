"""
One-time Migration & Cleanup for old `fb_collected_photos` (R2 Gallery) items:
1. Downloads each unused item from `fb_collected_photos`, generates clean 2-version
   (`ভার্সন 1` & `ভার্সন 2`) 9:16 images via Gemini into `safe_photos/`.
2. Deletes the old R2 object (`fb-safe-photos/...`) and deletes the row from `fb_collected_photos`.
3. Runs `sync_safe_photos()` so `safe_photos/` and `safe_photos_sync` are 100% in sync.

Run:
  python worker/migrate_old_r2_photos.py
"""
import io
import sys
import time
import urllib.request

from PIL import Image

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from collect_and_enhance_safe_photos import (
    V1_PROMPT,
    V2_PROMPT,
    _generate_gemini_version,
    _get_gemini_api_key,
    _load_seen_registry,
    _next_chobi_index,
    _save_seen_registry,
)
from fb_page_photo_scraper import add_log, compute_dhash, sb_fetch
from sync_safe_photos import SAFE_PHOTOS_ROOT, delete_from_r2, sync_safe_photos


def migrate_and_cleanup(with_gemini: bool = True):
    SAFE_PHOTOS_ROOT.mkdir(parents=True, exist_ok=True)
    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1") or []
    if not settings_rows:
        raise RuntimeError("automation_settings (id=1) not found.")
    settings = settings_rows[0]

    rows = sb_fetch("fb_collected_photos?select=id,r2_key,r2_url,source_hash,used_in_reel") or []
    print(f"[MIGRATE] Found {len(rows)} old fb_collected_photos rows.", flush=True)
    if not rows:
        sync_safe_photos()
        return

    client = None
    if with_gemini:
        from google import genai
        client = genai.Client(api_key=_get_gemini_api_key(settings))

    reg = _load_seen_registry()
    seen_dhashes = set(reg["dhashes"])
    sync_rows = sb_fetch("safe_photos_sync?select=filename") or []
    remote_names = {r["filename"] for r in sync_rows if r.get("filename")}
    next_idx = _next_chobi_index(remote_names)

    migrated = 0
    deleted = 0

    for row in rows:
        row_id = row["id"]
        r2_key = row.get("r2_key") or ""
        r2_url = row.get("r2_url") or ""
        src_hash = row.get("source_hash") or ""

        if client is not None and r2_url and not row.get("used_in_reel") and src_hash not in seen_dhashes:
            try:
                req = urllib.request.Request(r2_url, headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    raw_bytes = resp.read()
                with Image.open(io.BytesIO(raw_bytes)) as im:
                    if im.width >= 180 and im.height >= 180:
                        rgb = im.convert("RGB")
                        dhash = compute_dhash(rgb)
                        if dhash not in seen_dhashes:
                            buf = io.BytesIO()
                            rgb.save(buf, format="JPEG", quality=92)
                            src_jpeg = buf.getvalue()

                            print(f"[MIGRATE] Enhancing {row_id} -> ছবি {next_idx} via Gemini...", flush=True)
                            v1_img = _generate_gemini_version(client, src_jpeg, V1_PROMPT)
                            time.sleep(2.0)
                            v2_img = _generate_gemini_version(client, src_jpeg, V2_PROMPT)
                            time.sleep(2.0)

                            v1_path = SAFE_PHOTOS_ROOT / f"ছবি {next_idx} - ভার্সন 1.jpg"
                            v2_path = SAFE_PHOTOS_ROOT / f"ছবি {next_idx} - ভার্সন 2.jpg"
                            v1_img.save(v1_path, "JPEG", quality=94, optimize=True, subsampling=0)
                            v2_img.save(v2_path, "JPEG", quality=94, optimize=True, subsampling=0)

                            seen_dhashes.add(dhash)
                            if src_hash:
                                seen_dhashes.add(src_hash)
                            next_idx += 1
                            migrated += 1
            except Exception as exc:
                print(f"[MIGRATE] Skipped Gemini for {row_id} ({exc})", flush=True)

        # Delete old R2 object and Supabase row
        try:
            if r2_key:
                delete_from_r2(settings, r2_key)
        except Exception as exc:
            print(f"[MIGRATE] R2 delete warning ({r2_key}): {exc}", flush=True)

        try:
            sb_fetch(f"fb_collected_photos?id=eq.{row_id}", "DELETE")
            deleted += 1
        except Exception as exc:
            print(f"[MIGRATE] DB delete warning ({row_id}): {exc}", flush=True)

    reg["dhashes"] = list(seen_dhashes)
    _save_seen_registry(reg)

    sync_stats = sync_safe_photos()
    add_log("success", f"Migrated {migrated} old R2 photos via Gemini, deleted {deleted} old items, sync={sync_stats}")
    print(f"[MIGRATE] Done: migrated={migrated}, deleted={deleted}, sync={sync_stats}", flush=True)


if __name__ == "__main__":
    skip_gemini = "--delete-only" in sys.argv
    migrate_and_cleanup(with_gemini=not skip_gemini)
