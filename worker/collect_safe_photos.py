"""
Automated Safe Photo Collector & HD Enhancer for Facebook Reels
- Fetches clean/SFW thumbnails from the destination site's Supabase `videos` table
  (with fallback to AutoMode `automation_queue`).
- Smart-crops letterbox bars, borders, and edge watermarks/text banners.
- Upscales to HD (>=1080px wide) with Lanczos, artifact smoothing, color/contrast
  vibrancy boost, and UnsharpMask sharpening.
- Saves deduplicated .jpg files into assets/safe_photos/ and records only the
  destination /v/:id URL in assets/safe_photos/manifest.json (no raw titles).

Run:
  python worker/collect_safe_photos.py
  python worker/collect_safe_photos.py --limit 15
"""
import hashlib
import json
import os
import sys
import tempfile
import urllib.request
from pathlib import Path

from PIL import Image, ImageEnhance, ImageFilter, ImageStat

from reel_maker import BASE_DIR, SAFE_PHOTOS_DIR, is_safe_content

ENV_FILE = BASE_DIR / ".env"
MANIFEST_PATH = SAFE_PHOTOS_DIR / "manifest.json"


def _load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    for k in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SITE_BASE_URL"):
        if os.environ.get(k):
            env[k] = os.environ[k]
    return env


def _sb_get(base_url: str, service_key: str, path: str):
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}/rest/v1/{path}",
        method="GET",
        headers={
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else []


def _is_uniform_strip(strip_img: Image.Image) -> bool:
    """Detect solid/letterbox or low-detail banner strips."""
    gray = strip_img.convert("L")
    stat = ImageStat.Stat(gray)
    mean = stat.mean[0]
    std = stat.stddev[0]
    return std < 12.0 or mean < 16.0 or mean > 244.0


def smart_crop_clean_subject(img: Image.Image) -> Image.Image:
    """Trim black/white letterbox bars and edge watermarks without cutting the subject."""
    w, h = img.size
    max_trim_y = int(h * 0.22)
    max_trim_x = int(w * 0.16)
    step = max(4, min(w, h) // 80)

    top = 0
    while top < max_trim_y and _is_uniform_strip(img.crop((0, top, w, min(h, top + step)))):
        top += step

    bottom = h
    while (h - bottom) < max_trim_y and _is_uniform_strip(img.crop((0, max(0, bottom - step), w, bottom))):
        bottom -= step

    left = 0
    while left < max_trim_x and _is_uniform_strip(img.crop((left, top, min(w, left + step), bottom))):
        left += step

    right = w
    while (w - right) < max_trim_x and _is_uniform_strip(img.crop((max(0, right - step), top, right, bottom))):
        right -= step

    # Extra subtle edge trim (4% vertical, 2% horizontal) to clip corner watermarks
    cur_w = max(1, right - left)
    cur_h = max(1, bottom - top)
    pad_x = int(cur_w * 0.02)
    pad_y = int(cur_h * 0.04)
    crop_box = (
        min(right - 1, left + pad_x),
        min(bottom - 1, top + pad_y),
        max(left + 1, right - pad_x),
        max(top + 1, bottom - pad_y),
    )
    cropped = img.crop(crop_box)
    return cropped if (cropped.width >= 160 and cropped.height >= 160) else img


def enhance_to_hd(img: Image.Image, min_width: int = 1080) -> Image.Image:
    """Upscale to >=1080px wide with Lanczos, artifact smoothing, vibrancy, and crisp sharpening."""
    rgb = img.convert("RGB")
    if rgb.width < min_width:
        scale = min_width / rgb.width
        new_size = (min_width, max(1, int(rgb.height * scale)))
        rgb = rgb.resize(new_size, Image.Resampling.LANCZOS)

    # Subtle artifact denoising blended at 20%
    denoised = rgb.filter(ImageFilter.MedianFilter(size=3))
    rgb = Image.blend(rgb, denoised, 0.20)

    # Contrast, color vibrancy, and slight brightness lift
    rgb = ImageEnhance.Contrast(rgb).enhance(1.08)
    rgb = ImageEnhance.Color(rgb).enhance(1.12)
    rgb = ImageEnhance.Brightness(rgb).enhance(1.02)

    # Crisp unsharp mask
    rgb = rgb.filter(ImageFilter.UnsharpMask(radius=1.6, percent=135, threshold=3))
    return rgb


def load_manifest() -> dict[str, dict]:
    if MANIFEST_PATH.exists():
        try:
            return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_manifest(manifest: dict[str, dict]) -> None:
    SAFE_PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2), encoding="utf-8")


def _fetch_candidates(env: dict[str, str]) -> tuple[list[dict], str]:
    sb_url = env.get("SUPABASE_URL", "").rstrip("/")
    sb_key = env.get("SUPABASE_SERVICE_ROLE_KEY", "")
    site_base = env.get("SITE_BASE_URL", "https://dekhbi-naki.pages.dev").rstrip("/")
    if not sb_url or not sb_key:
        raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env")

    settings_rows = _sb_get(sb_url, sb_key, "automation_settings?id=eq.1&limit=1")
    settings = settings_rows[0] if settings_rows else {}
    site_base = (settings.get("dest_site_url") or site_base).rstrip("/")
    dest_url = (settings.get("dest_supabase_url") or "").strip().rstrip("/")
    dest_key = (settings.get("dest_supabase_service_key") or "").strip()

    candidates: list[dict] = []
    if dest_url and dest_key:
        try:
            videos = _sb_get(
                dest_url,
                dest_key,
                "videos?select=id,title,thumbnail_url,created_at&order=created_at.desc&limit=100",
            )
            for v in videos or []:
                thumb = (v.get("thumbnail_url") or "").strip()
                title = (v.get("title") or "").strip()
                vid = v.get("id")
                if not thumb or not vid:
                    continue
                if not is_safe_content(title):
                    continue
                candidates.append({
                    "thumbnail_url": thumb,
                    "destination_url": f"{site_base}/v/{vid}",
                })
        except Exception as exc:
            print(f"[COLLECT] Destination videos fetch warning: {exc}")

    # Fallback / supplement from AutoMode automation_queue
    if len(candidates) < 30:
        try:
            queue = _sb_get(
                sb_url,
                sb_key,
                "automation_queue?upload_status=eq.uploaded&select=id,title,thumbnail_url,destination_url&order=created_at.desc&limit=100",
            )
            seen_thumbs = {c["thumbnail_url"] for c in candidates}
            for row in queue or []:
                thumb = (row.get("thumbnail_url") or "").strip()
                title = (row.get("title") or "").strip()
                if not thumb or thumb in seen_thumbs or not is_safe_content(title):
                    continue
                seen_thumbs.add(thumb)
                candidates.append({
                    "thumbnail_url": thumb,
                    "destination_url": (row.get("destination_url") or site_base).strip(),
                })
        except Exception as exc:
            print(f"[COLLECT] Queue fetch warning: {exc}")

    return candidates, site_base


def collect_safe_photos(limit: int = 15) -> list[Path]:
    """Download, smart-crop, HD-enhance, and save up to `limit` new SFW photos."""
    SAFE_PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    env = _load_env()
    manifest = load_manifest()
    candidates, _ = _fetch_candidates(env)

    saved: list[Path] = []
    for item in candidates:
        if len(saved) >= limit:
            break
        thumb_url = item["thumbnail_url"]
        url_hash = hashlib.sha256(thumb_url.encode("utf-8")).hexdigest()[:12]
        filename = f"safe_{url_hash}.jpg"
        out_path = SAFE_PHOTOS_DIR / filename

        if out_path.exists():
            if filename not in manifest:
                manifest[filename] = {"destination_url": item["destination_url"]}
            continue

        tmp_path = None
        try:
            req = urllib.request.Request(thumb_url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw_bytes = resp.read()
            if len(raw_bytes) < 4096:
                continue

            with tempfile.NamedTemporaryFile(suffix=".img", delete=False) as tmp:
                tmp.write(raw_bytes)
                tmp_path = tmp.name

            with Image.open(tmp_path) as im:
                if im.width < 200 or im.height < 200:
                    continue
                cropped = smart_crop_clean_subject(im.convert("RGB"))
                enhanced = enhance_to_hd(cropped, min_width=1080)
                enhanced.save(out_path, "JPEG", quality=94, optimize=True, subsampling=0)

            manifest[filename] = {"destination_url": item["destination_url"]}
            saved.append(out_path)
            print(f"[COLLECT] Saved HD safe photo: {filename} ({enhanced.width}x{enhanced.height})")
        except Exception as exc:
            print(f"[COLLECT] Skipped {thumb_url}: {exc}")
        finally:
            if tmp_path and os.path.exists(tmp_path):
                os.remove(tmp_path)

    save_manifest(manifest)
    return saved


if __name__ == "__main__":
    batch_limit = 15
    if "--limit" in sys.argv:
        idx = sys.argv.index("--limit")
        if idx + 1 < len(sys.argv):
            batch_limit = max(1, int(sys.argv[idx + 1]))
    added = collect_safe_photos(limit=batch_limit)
    print(f"Collected {len(added)} new HD safe photos into {SAFE_PHOTOS_DIR}")
