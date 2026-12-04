"""
Automated Multi-Page Facebook Photo Collector + Strict Deduplication + Gemini 2-Version Enhancer
- Iterates through all configured Facebook Page URLs/usernames (`fb_photo_sources` or --urls).
- Enforces strict deduplication via normalized URL, media ID, dHash, Supabase tables,
  and local registry `safe_photos/.seen_hashes.json`.
- Uses Gemini API (`gemini-2.5-flash-image` via `google-genai`) to generate 2 clean 9:16 versions:
    * `<base> - ভার্সন 1.jpg`: Clean HD restoration preserving subject, outfit, and natural setting.
    * `<base> - ভার্সন 2.jpg`: Refined HD variation with matching cinematic background & lighting.
- Saves both into `safe_photos/` and runs `sync_safe_photos()` so they appear in the Dashboard
  and remain paired for `fb_reels_worker.py`.

Run:
  python worker/collect_and_enhance_safe_photos.py --limit 5
  python worker/collect_and_enhance_safe_photos.py --urls "https://www.facebook.com/PageA,PageB" --limit 5
"""
import asyncio
import datetime
import io
import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from fb_page_photo_scraper import add_log, compute_dhash, sb_fetch, scrape_facebook_page_photos
from reel_maker import BASE_DIR
from sync_safe_photos import SAFE_PHOTOS_ROOT, sync_safe_photos

SEEN_REGISTRY_PATH = SAFE_PHOTOS_ROOT / ".seen_hashes.json"
MEDIA_ID_RE = re.compile(r"(\d{10,})_")
CHOBI_NUM_RE = re.compile(r"^ছবি\s+(\d+)\s*[-–—]", re.IGNORECASE)

V1_PROMPT = (
    "Restore and enhance this photo into a crisp, high-definition 9:16 vertical portrait photograph. "
    "Keep the exact person, facial identity, outfit, pose, and natural setting intact. "
    "Completely remove any overlaid text, Bangla or English captions, emojis, stickers, watermarks, "
    "logos, and black or blurred letterbox borders. Output only a clean, realistic photograph."
)

V2_PROMPT = (
    "Create an enhanced high-definition 9:16 vertical portrait variation of this exact person. "
    "Strictly preserve the person's facial identity, hair, and pose, while upgrading the lighting, "
    "color grading, and refining the background into a clean, aesthetic, matching natural/studio setting. "
    "Do not include any text, emojis, stickers, watermarks, or borders."
)


def _normalize_fb_url(raw: str) -> str:
    s = raw.strip()
    if not s:
        return ""
    if s.startswith("http://") or s.startswith("https://"):
        return s
    return f"https://www.facebook.com/{s.lstrip('/')}"


def _extract_media_id(img_url: str) -> str | None:
    path_only = img_url.split("?")[0]
    m = MEDIA_ID_RE.search(path_only)
    return m.group(1) if m else None


def _load_seen_registry() -> dict[str, list[str]]:
    if not SEEN_REGISTRY_PATH.exists():
        return {"urls": [], "media_ids": [], "dhashes": []}
    try:
        data = json.loads(SEEN_REGISTRY_PATH.read_text(encoding="utf-8"))
        return {
            "urls": list(data.get("urls") or []),
            "media_ids": list(data.get("media_ids") or []),
            "dhashes": list(data.get("dhashes") or []),
        }
    except Exception:
        return {"urls": [], "media_ids": [], "dhashes": []}


def _save_seen_registry(reg: dict[str, list[str]]) -> None:
    SAFE_PHOTOS_ROOT.mkdir(parents=True, exist_ok=True)
    SEEN_REGISTRY_PATH.write_text(
        json.dumps(
            {
                "urls": sorted(set(reg["urls"])),
                "media_ids": sorted(set(reg["media_ids"])),
                "dhashes": sorted(set(reg["dhashes"])),
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )


def _next_chobi_index(existing_remote_names: set[str]) -> int:
    max_idx = 0
    names = set(existing_remote_names)
    if SAFE_PHOTOS_ROOT.exists():
        names.update(p.name for p in SAFE_PHOTOS_ROOT.iterdir() if p.is_file())
    for name in names:
        m = CHOBI_NUM_RE.match(name)
        if m:
            max_idx = max(max_idx, int(m.group(1)))
    return max_idx + 1


def _get_gemini_api_key(settings: dict) -> str:
    key = (
        os.environ.get("GEMINI_API_KEY")
        or os.environ.get("GOOGLE_API_KEY")
        or settings.get("gemini_api_key")
        or ""
    ).strip()
    if not key:
        env_file = BASE_DIR / ".env"
        if env_file.exists():
            for line in env_file.read_text(encoding="utf-8").splitlines():
                if line.startswith("GEMINI_API_KEY="):
                    key = line.split("=", 1)[1].strip()
                    break
    if not key:
        raise RuntimeError("Missing GEMINI_API_KEY in environment, .env, or automation_settings.")
    return key


def _generate_gemini_version(client, source_jpeg: bytes, prompt: str, retries: int = 2) -> Image.Image:
    """Call gemini-2.5-flash-image with rate-limit retry and return a PIL Image."""
    from google.genai import types

    last_err = None
    for attempt in range(retries + 1):
        try:
            response = client.models.generate_content(
                model="gemini-2.5-flash-image",
                contents=[
                    prompt,
                    types.Part.from_bytes(data=source_jpeg, mime_type="image/jpeg"),
                ],
                config=types.GenerateContentConfig(
                    response_modalities=["IMAGE"],
                    image_config=types.ImageConfig(aspect_ratio="9:16"),
                ),
            )
            for part in getattr(response, "parts", []) or []:
                if getattr(part, "inline_data", None):
                    raw_bytes = part.inline_data.data
                    return Image.open(io.BytesIO(raw_bytes)).convert("RGB")
            raise RuntimeError("Gemini response contained no image part.")
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                wait_s = 5 * (attempt + 1)
                print(f"[GEMINI] Retry {attempt + 1}/{retries} after {wait_s}s ({exc})", flush=True)
                time.sleep(wait_s)
    raise RuntimeError(f"Gemini image generation failed: {last_err}")


async def collect_and_enhance(page_urls: list[str], limit_per_page: int = 5) -> int:
    from google import genai

    SAFE_PHOTOS_ROOT.mkdir(parents=True, exist_ok=True)
    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1") or []
    if not settings_rows:
        raise RuntimeError("automation_settings (id=1) not found.")
    settings = settings_rows[0]

    gemini_key = _get_gemini_api_key(settings)
    client = genai.Client(api_key=gemini_key)

    # Load all deduplication sources
    reg = _load_seen_registry()
    seen_urls = set(reg["urls"])
    seen_media_ids = set(reg["media_ids"])
    seen_dhashes = set(reg["dhashes"])

    fb_rows = sb_fetch("fb_collected_photos?select=source_hash") or []
    seen_dhashes.update(r["source_hash"] for r in fb_rows if r.get("source_hash"))

    sync_rows = sb_fetch("safe_photos_sync?select=filename") or []
    remote_names = {r["filename"] for r in sync_rows if r.get("filename")}
    next_idx = _next_chobi_index(remote_names)

    total_pairs_created = 0

    for raw_url in page_urls:
        page_url = _normalize_fb_url(raw_url)
        if not page_url:
            continue

        add_log("info", f"Gemini Safe-Photos: scanning {page_url}...")
        try:
            candidates = await scrape_facebook_page_photos(page_url, limit=limit_per_page * 2)
        except Exception as exc:
            add_log("warn", f"Failed to scrape {page_url}: {exc}")
            continue

        created_for_page = 0
        for item in candidates:
            if created_for_page >= limit_per_page:
                break

            img_url = item["url"]
            clean_url = img_url.split("?")[0]
            media_id = _extract_media_id(img_url)

            if clean_url in seen_urls or (media_id and media_id in seen_media_ids):
                continue

            try:
                req = urllib.request.Request(img_url, headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    raw_bytes = resp.read()
                if len(raw_bytes) < 8192:
                    continue

                with Image.open(io.BytesIO(raw_bytes)) as im:
                    if im.width < 180 or im.height < 180:
                        continue
                    rgb = im.convert("RGB")
                    dhash = compute_dhash(rgb)
                    if dhash in seen_dhashes:
                        seen_urls.add(clean_url)
                        if media_id:
                            seen_media_ids.add(media_id)
                        continue

                    buf = io.BytesIO()
                    rgb.save(buf, format="JPEG", quality=92)
                    src_jpeg = buf.getvalue()

                print(f"[GEMINI] Generating v1 & v2 for ছবি {next_idx} (dHash={dhash})...", flush=True)
                v1_img = _generate_gemini_version(client, src_jpeg, V1_PROMPT)
                time.sleep(2.5)
                v2_img = _generate_gemini_version(client, src_jpeg, V2_PROMPT)
                time.sleep(2.5)

                base_name = f"ছবি {next_idx}"
                v1_path = SAFE_PHOTOS_ROOT / f"{base_name} - ভার্সন 1.jpg"
                v2_path = SAFE_PHOTOS_ROOT / f"{base_name} - ভার্সন 2.jpg"
                v1_img.save(v1_path, "JPEG", quality=94, optimize=True, subsampling=0)
                v2_img.save(v2_path, "JPEG", quality=94, optimize=True, subsampling=0)

                seen_urls.add(clean_url)
                if media_id:
                    seen_media_ids.add(media_id)
                seen_dhashes.add(dhash)
                _save_seen_registry({
                    "urls": list(seen_urls),
                    "media_ids": list(seen_media_ids),
                    "dhashes": list(seen_dhashes),
                })

                next_idx += 1
                created_for_page += 1
                total_pairs_created += 1
                print(f"[GEMINI] Saved pair: {v1_path.name} & {v2_path.name}", flush=True)
            except Exception as exc:
                print(f"[GEMINI] Skipped {clean_url}: {exc}", flush=True)

        add_log("success", f"Gemini Safe-Photos: created {created_for_page} pair(s) from {page_url}.")

    if total_pairs_created > 0:
        sync_stats = sync_safe_photos()
        add_log("success", f"Two-way sync complete after Gemini enhancement: {sync_stats}")

    return total_pairs_created


async def main():
    limit = 5
    if "--limit" in sys.argv:
        idx = sys.argv.index("--limit")
        if idx + 1 < len(sys.argv):
            limit = max(1, int(sys.argv[idx + 1]))

    cli_urls: list[str] = []
    if "--urls" in sys.argv:
        idx = sys.argv.index("--urls")
        if idx + 1 < len(sys.argv):
            cli_urls = [u.strip() for u in sys.argv[idx + 1].replace("\n", ",").split(",") if u.strip()]

    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1") or []
    settings = settings_rows[0] if settings_rows else {}

    if "--cron" in sys.argv and not settings.get("fb_photo_auto_enabled"):
        print("[GEMINI] Cron skipped (fb_photo_auto_enabled is OFF).", flush=True)
        return

    urls = cli_urls
    if not urls:
        saved = settings.get("fb_photo_sources") or []
        if isinstance(saved, list):
            urls = [str(u).strip() for u in saved if str(u).strip()]

    if not urls:
        print("No Facebook Page URLs provided (--urls) or saved in fb_photo_sources.", flush=True)
        return

    try:
        await collect_and_enhance(urls, limit_per_page=limit)
        if "--cron" in sys.argv:
            sb_fetch(
                "automation_settings?id=eq.1",
                "PATCH",
                {"fb_photo_last_run_at": datetime.datetime.now(datetime.timezone.utc).isoformat()},
            )
    except Exception as exc:
        add_log("error", f"Collect & Send (Gemini) failed: {exc}")
        raise
    finally:
        try:
            sb_fetch("automation_settings?id=eq.1", "PATCH", {"fb_photo_scrape_url": ""})
        except Exception:
            pass


if __name__ == "__main__":
    asyncio.run(main())
