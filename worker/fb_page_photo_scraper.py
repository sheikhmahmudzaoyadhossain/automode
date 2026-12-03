"""
Facebook Page Photo Collector + Cleaner + Cloudflare R2 Uploader
- Reuses persistent Playwright session (./fb_session) to visit a Facebook Page's /photos tab.
- Skips avatars, icons, emojis, and small thumbnails; deduplicates via source_hash.
- Cleans & enhances each photo via smart_crop_clean_subject + enhance_to_hd (from collect_safe_photos.py).
- Uploads directly to Cloudflare R2 under prefix `fb-safe-photos/` using AWS SigV4 (zero Supabase Storage).
- Saves only lightweight R2 metadata into `fb_collected_photos` and cleans up temp files.

Run:
  python worker/fb_page_photo_scraper.py --url "https://www.facebook.com/SomePage" --limit 15
  python worker/fb_page_photo_scraper.py   # Picks up pending fb_photo_scrape_url from automation_settings
"""
import asyncio
import datetime
import hashlib
import hmac
import io
import json
import os
import sys
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image

from collect_safe_photos import _load_env, enhance_to_hd
from reel_maker import BASE_DIR

_OCR_ENGINE = None
_LAMA_ENGINE = None
_LAMA_CHECKED = False


def _get_ocr():
    global _OCR_ENGINE
    if _OCR_ENGINE is None:
        try:
            from rapidocr_onnxruntime import RapidOCR
            _OCR_ENGINE = RapidOCR()
        except Exception:
            _OCR_ENGINE = False
    return _OCR_ENGINE if _OCR_ENGINE is not False else None


def _get_lama():
    global _LAMA_ENGINE, _LAMA_CHECKED
    if not _LAMA_CHECKED:
        _LAMA_CHECKED = True
        try:
            from simple_lama_inpainting import SimpleLama
            _LAMA_ENGINE = SimpleLama()
        except Exception:
            _LAMA_ENGINE = None
    return _LAMA_ENGINE


def compute_dhash(pil_img: Image.Image, hash_size: int = 8) -> str:
    """Compute a 64-bit perceptual difference hash (dHash) for visual deduplication."""
    gray = pil_img.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.LANCZOS)
    pixels = list(gray.getdata())
    bits = []
    for row in range(hash_size):
        row_start = row * (hash_size + 1)
        for col in range(hash_size):
            bits.append("1" if pixels[row_start + col] > pixels[row_start + col + 1] else "0")
    hex_str = f"{int(''.join(bits), 2):0{hash_size * 2}x}"
    return f"dhash_{hex_str}"


def erase_text_and_emojis(pil_img: Image.Image) -> Image.Image | None:
    """
    Multi-signal overlay mask + AI LaMa inpainting:
      - Protects detected faces (Haar cascade exclusion zone)
      - Top Banner Zone (top 14%): bright/neon/high-contrast text strokes
      - Bottom Overlay Zone (bottom 34%): HSV saturation + Canny edges + morphological closing + RapidOCR
      - Dilates mask 15px and reconstructs background via SimpleLama (fallback: cv2.INPAINT_NS)
    Returns None if the image is a pure graphic/text banner.
    """
    try:
        import cv2
        import numpy as np
    except Exception:
        return pil_img

    rgb = np.array(pil_img.convert("RGB"))
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    h, w = bgr.shape[:2]
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)

    # 1. Tightened face exclusion mask (eyes/nose/mouth center only — no upward forehead padding)
    face_mask = np.zeros((h, w), dtype=np.uint8)
    try:
        cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
        face_cascade = cv2.CascadeClassifier(cascade_path)
        faces = face_cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(36, 36))
        for (fx, fy, fw, fh) in faces:
            x1 = max(0, fx + int(fw * 0.10))
            y1 = max(0, fy + int(fh * 0.14))
            x2 = min(w, fx + int(fw * 0.90))
            y2 = min(h, fy + int(fh * 0.92))
            if x2 > x1 and y2 > y1:
                cv2.rectangle(face_mask, (x1, y1), (x2, y2), 255, -1)
    except Exception:
        pass

    top_banner_end = int(h * 0.24)
    bot_zone_start = int(h * 0.66)  # bottom 34%
    inpaint_mask = np.zeros((h, w), dtype=np.uint8)

    # 2. RapidOCR text detection + pure-text-banner guard
    ocr = _get_ocr()
    center_text_area = 0
    if ocr is not None:
        try:
            result, _ = ocr(bgr)
            if result:
                for item in result:
                    box = np.array(item[0], dtype=np.int32)
                    cy = float(np.mean(box[:, 1]))
                    _, _, bw, bh = cv2.boundingRect(box)
                    if top_banner_end <= cy <= bot_zone_start:
                        center_text_area += bw * bh
                    if cy < int(h * 0.28) or cy > int(h * 0.60):
                        cv2.fillPoly(inpaint_mask, [box], 255)
        except Exception:
            pass

    center_area = max(1, w * max(1, bot_zone_start - top_banner_end))
    if center_text_area / center_area > 0.35:
        return None

    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    edges = cv2.Canny(gray, 80, 200)

    # 3. Top Text Zone (top 24%): bright/high-contrast/neon/outlined text strokes (2023, 26, ME IN 2026)
    top_zone = np.zeros((h, w), dtype=np.uint8)
    top_zone[:top_banner_end, :] = 255
    top_sat = ((hsv[:, :, 1] > 95) & (hsv[:, :, 2] > 120)).astype(np.uint8) * 255
    top_bright = ((hsv[:, :, 1] < 70) & (hsv[:, :, 2] > 205)).astype(np.uint8) * 255
    top_edges = cv2.dilate(edges, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 3)))
    top_signal = cv2.bitwise_and(cv2.bitwise_or(cv2.bitwise_or(top_sat, top_bright), top_edges), top_zone)
    top_closed = cv2.morphologyEx(top_signal, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (19, 9)))
    num_top, lbl_top, st_top, _ = cv2.connectedComponentsWithStats(top_closed, connectivity=8)
    for lbl in range(1, num_top):
        area = st_top[lbl, cv2.CC_STAT_AREA]
        if area >= max(50, int(w * h * 0.00018)):
            inpaint_mask[lbl_top == lbl] = 255

    # 4. Bottom Overlay Zone (bottom 34%): HSV saturation + Canny edges + morphological closing (Bangla text)
    bot_zone = np.zeros((h, w), dtype=np.uint8)
    bot_zone[bot_zone_start:, :] = 255
    bot_sat = ((hsv[:, :, 1] > 115) & (hsv[:, :, 2] > 130)).astype(np.uint8) * 255
    bot_bright = ((hsv[:, :, 1] < 55) & (hsv[:, :, 2] > 220)).astype(np.uint8) * 255
    bot_color = cv2.bitwise_or(bot_sat, bot_bright)
    bot_edge_dense = cv2.dilate(edges, cv2.getStructuringElement(cv2.MORPH_RECT, (7, 5)))
    bot_combined = cv2.bitwise_and(cv2.bitwise_and(bot_color, bot_edge_dense), bot_zone)
    bot_vivid = cv2.bitwise_and(((hsv[:, :, 1] > 155) & (hsv[:, :, 2] > 150)).astype(np.uint8) * 255, bot_zone)
    bot_signal = cv2.bitwise_or(bot_combined, bot_vivid)
    bot_closed = cv2.morphologyEx(bot_signal, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (21, 11)))

    num_bot, lbl_bot, st_bot, _ = cv2.connectedComponentsWithStats(bot_closed, connectivity=8)
    min_bot_blob = max(80, int(w * h * 0.00025))
    max_bot_blob = int(w * h * 0.14)
    for lbl in range(1, num_bot):
        area = st_bot[lbl, cv2.CC_STAT_AREA]
        if min_bot_blob <= area <= max_bot_blob:
            inpaint_mask[lbl_bot == lbl] = 255

    # 5. Mid-Bottom Floating Emoji Zone (50%-95% height): compact saturated circular blobs (blue/yellow/orange)
    emoji_zone = np.zeros((h, w), dtype=np.uint8)
    emoji_zone[int(h * 0.50):int(h * 0.95), :] = 255
    emoji_hsv = ((hsv[:, :, 1] > 115) & (hsv[:, :, 2] > 110)).astype(np.uint8) * 255
    emoji_cand = cv2.bitwise_and(emoji_hsv, emoji_zone)
    emoji_cand = cv2.bitwise_and(emoji_cand, cv2.bitwise_not(face_mask))
    emoji_cand = cv2.morphologyEx(emoji_cand, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    contours, _ = cv2.findContours(emoji_cand, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_emoji_area = max(120, int(w * h * 0.0003))
    max_emoji_area = int(w * h * 0.025)
    for cnt in contours:
        area = cv2.contourArea(cnt)
        if not (min_emoji_area <= area <= max_emoji_area):
            continue
        perim = cv2.arcLength(cnt, True)
        if perim <= 0:
            continue
        circularity = (4.0 * 3.14159265 * area) / (perim * perim)
        _, _, cw, ch = cv2.boundingRect(cnt)
        aspect = cw / max(1, ch)
        if circularity >= 0.42 and 0.6 <= aspect <= 1.65:
            cv2.drawContours(inpaint_mask, [cnt], -1, 255, -1)

    # Protect faces
    inpaint_mask = cv2.bitwise_and(inpaint_mask, cv2.bitwise_not(face_mask))
    if np.count_nonzero(inpaint_mask) == 0:
        return pil_img

    # 6. Dilate combined mask (16px) so outlines & drop shadows are 100% covered
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17))
    dilated_mask = cv2.dilate(inpaint_mask, kernel, iterations=1)
    dilated_mask = cv2.bitwise_and(dilated_mask, cv2.bitwise_not(face_mask))

    # 6. True AI LaMa Inpainting (fallback to cv2.INPAINT_NS)
    lama = _get_lama()
    if lama is not None:
        try:
            mask_pil = Image.fromarray(dilated_mask, mode="L")
            inpainted = lama(pil_img.convert("RGB"), mask_pil)
            if inpainted.size != (w, h):
                inpainted = inpainted.crop((0, 0, w, h))
            return inpainted
        except Exception:
            pass

    inpainted_bgr = cv2.inpaint(bgr, dilated_mask, inpaintRadius=5, flags=cv2.INPAINT_NS)
    inpainted_rgb = cv2.cvtColor(inpainted_bgr, cv2.COLOR_BGR2RGB)
    return Image.fromarray(inpainted_rgb)

SESSION_DIR = BASE_DIR / "fb_session"
ENV = _load_env()
SUPABASE_URL = ENV.get("SUPABASE_URL", "").rstrip("/")
SERVICE_KEY = ENV.get("SUPABASE_SERVICE_ROLE_KEY", "")


def sb_fetch(path: str, method: str = "GET", body: dict | list | None = None):
    if not SUPABASE_URL or not SERVICE_KEY:
        raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env")
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        f"{SUPABASE_URL}/rest/v1/{path}",
        data=data,
        method=method,
        headers={
            "apikey": SERVICE_KEY,
            "Authorization": f"Bearer {SERVICE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else None


def add_log(level: str, message: str):
    print(f"[FB_PHOTOS] [{level.upper()}] {message}", flush=True)
    try:
        sb_fetch("automation_logs", "POST", {"stage": "SCHEDULER", "level": level, "message": message})
    except Exception:
        pass


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _get_signature_key(secret_key: str, date_stamp: str, region: str, service: str) -> bytes:
    k_date = _sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _sign(k_date, region)
    k_service = _sign(k_region, service)
    return _sign(k_service, "aws4_request")


def upload_bytes_to_r2(settings: dict, r2_key: str, payload: bytes, content_type: str = "image/jpeg") -> str:
    """Upload bytes directly to Cloudflare R2 using AWS SigV4 PUT and return public URL."""
    account_id = (os.environ.get("R2_ACCOUNT_ID") or "").strip()
    env_endpoint = (os.environ.get("R2_ENDPOINT") or (f"https://{account_id}.r2.cloudflarestorage.com" if account_id else "")).strip()
    endpoint = (settings.get("r2_endpoint") or env_endpoint).strip().rstrip("/")
    bucket = (settings.get("r2_bucket_name") or os.environ.get("R2_BUCKET_NAME") or "").strip().strip("/")
    access_key = (settings.get("r2_access_key_id") or os.environ.get("R2_ACCESS_KEY_ID") or "").strip()
    secret_key = (settings.get("r2_secret_access_key") or os.environ.get("R2_SECRET_ACCESS_KEY") or "").strip()
    public_url = (settings.get("r2_public_url") or os.environ.get("R2_PUBLIC_URL") or "").strip().rstrip("/")

    if not all([endpoint, bucket, access_key, secret_key, public_url]):
        raise RuntimeError("Cloudflare R2 credentials are incomplete in automation_settings or env.")

    clean_key = r2_key.lstrip("/")
    target_url = f"{endpoint}/{bucket}/{clean_key}"
    parsed = urllib.parse.urlparse(target_url)
    host = parsed.netloc
    canonical_uri = urllib.parse.quote(parsed.path, safe="/-_.~")

    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    region = "auto"
    service = "s3"

    payload_hash = hashlib.sha256(payload).hexdigest()
    canonical_headers = (
        f"content-type:{content_type}\n"
        f"host:{host}\n"
        f"x-amz-content-sha256:{payload_hash}\n"
        f"x-amz-date:{amz_date}\n"
    )
    signed_headers = "content-type;host;x-amz-content-sha256;x-amz-date"
    canonical_request = f"PUT\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

    credential_scope = f"{date_stamp}/{region}/{service}/aws4_request"
    string_to_sign = (
        f"AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n"
        f"{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"
    )
    signing_key = _get_signature_key(secret_key, date_stamp, region, service)
    signature = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    auth_header = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )

    req = urllib.request.Request(
        target_url,
        data=payload,
        method="PUT",
        headers={
            "Content-Type": content_type,
            "Cache-Control": "public, max-age=31536000",
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
            "Authorization": auth_header,
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        if resp.status not in (200, 201, 204):
            raise RuntimeError(f"R2 upload returned status {resp.status}")

    return f"{public_url}/{clean_key}"


def _build_base_page_url(page_url: str) -> str:
    clean = page_url.strip().rstrip("/")
    for suffix in ("/photos", "/reels", "/videos"):
        if clean.endswith(suffix):
            clean = clean[: -len(suffix)]
    return clean


def _build_reels_url(page_url: str) -> str:
    clean = _build_base_page_url(page_url)
    if "sk=reels_tab" in clean:
        return clean
    if "profile.php?id=" in clean:
        base, _, qs = clean.partition("?")
        params = [p for p in qs.split("&") if p and not p.startswith("sk=")]
        params.append("sk=reels_tab")
        return f"{base}?{'&'.join(params)}"
    return f"{clean}/reels/"


async def scrape_facebook_page_photos(page_url: str, limit: int = 15) -> list[dict]:
    """
    Prioritize clean regular feed post photos first, then Reels tab thumbnails if needed
    (always excluding profile/cover photos). Returns list of {url, is_reel_thumb}.
    """
    from playwright.async_api import async_playwright

    reels_url = _build_reels_url(page_url)
    base_url = _build_base_page_url(page_url)
    collected: list[dict] = []
    seen_paths: set[str] = set()

    async with async_playwright() as pw:
        browser = None
        if SESSION_DIR.exists() and (SESSION_DIR / "Default").exists():
            context = await pw.chromium.launch_persistent_context(
                user_data_dir=str(SESSION_DIR),
                headless=True,
                viewport={"width": 1280, "height": 900},
            )
        else:
            browser = await pw.chromium.launch(headless=True)
            context = await browser.new_context(
                viewport={"width": 1280, "height": 900},
                user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            )
        page = context.pages[0] if context.pages else await context.new_page()

        # Stage 1 (Priority): Regular Feed Posts (clean photos without text overlays)
        await page.goto(base_url, wait_until="domcontentloaded", timeout=45000)
        await asyncio.sleep(4)

        if "login" in page.url.lower():
            await context.close()
            raise RuntimeError("Facebook session is not logged in. Run python worker/fb_session_init.py first.")

        for _ in range(6):
            imgs = await page.evaluate(
                """() => {
                    const out = [];
                    const articles = document.querySelectorAll('div[role="article"]');
                    for (const art of articles) {
                        const headerText = (art.innerText || '').slice(0, 220).toLowerCase();
                        if (
                            headerText.includes('updated his profile picture') ||
                            headerText.includes('updated her profile picture') ||
                            headerText.includes('updated their profile picture') ||
                            headerText.includes('updated its cover photo') ||
                            headerText.includes('updated their cover photo') ||
                            headerText.includes('updated his cover photo') ||
                            headerText.includes('updated her cover photo')
                        ) {
                            continue;
                        }
                        for (const img of art.querySelectorAll('a[href*="/photo"] img')) {
                            if (img.closest('[data-pagelet*="ProfileCover" i], [data-pagelet*="ProfilePhoto" i]')) continue;
                            const src = img.currentSrc || img.src || '';
                            const alt = (img.alt || '').toLowerCase();
                            if (!src.includes('scontent')) continue;
                            if (src.includes('emoji') || src.includes('static.xx')) continue;
                            if (alt.includes('profile picture') || alt.includes('cover photo')) continue;
                            const w = img.naturalWidth || img.width || 0;
                            const h = img.naturalHeight || img.height || 0;
                            if (w >= 260 && h >= 260) {
                                out.push(src);
                            }
                        }
                    }
                    return out;
                }"""
            )
            for src in imgs:
                base_key = src.split("?")[0]
                if base_key in seen_paths:
                    continue
                seen_paths.add(base_key)
                collected.append({"url": src, "is_reel_thumb": False})
                if len(collected) >= limit * 2:
                    break
            if len(collected) >= limit * 2:
                break
            await page.evaluate("window.scrollBy(0, 1400)")
            await asyncio.sleep(2.0)

        # Stage 2 (Secondary): Reels Tab thumbnails if feed posts didn't fill the batch
        if len(collected) < limit:
            await page.goto(reels_url, wait_until="domcontentloaded", timeout=45000)
            await asyncio.sleep(4)
            for _ in range(6):
                imgs = await page.evaluate(
                    """() => {
                        const out = [];
                        const links = document.querySelectorAll('a[href*="/reel/"]');
                        for (const link of links) {
                            if (link.closest('[data-pagelet*="ProfileCover" i], [data-pagelet*="ProfilePhoto" i]')) continue;
                            for (const img of link.querySelectorAll('img')) {
                                const src = img.currentSrc || img.src || '';
                                const alt = (img.alt || '').toLowerCase();
                                if (!src.includes('scontent')) continue;
                                if (src.includes('emoji') || src.includes('static.xx')) continue;
                                if (alt.includes('profile picture') || alt.includes('cover photo')) continue;
                                const w = img.naturalWidth || img.width || 0;
                                const h = img.naturalHeight || img.height || 0;
                                if (w >= 180 && h >= 220) {
                                    out.push(src);
                                }
                            }
                        }
                        return out;
                    }"""
                )
                for src in imgs:
                    base_key = src.split("?")[0]
                    if base_key in seen_paths:
                        continue
                    seen_paths.add(base_key)
                    collected.append({"url": src, "is_reel_thumb": True})
                    if len(collected) >= limit * 2:
                        break
                if len(collected) >= limit * 2:
                    break
                await page.evaluate("window.scrollBy(0, 1400)")
                await asyncio.sleep(2.0)

        await context.close()
        if browser is not None:
            await browser.close()
    return collected


async def collect_and_upload_fb_photos(page_url: str, limit: int = 15) -> int:
    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1")
    if not settings_rows:
        raise RuntimeError("automation_settings (id=1) not found.")
    settings = settings_rows[0]

    existing_rows = sb_fetch("fb_collected_photos?select=source_hash") or []
    existing_hashes = {r["source_hash"] for r in existing_rows}

    add_log("info", f"Cloud scraper opening {page_url}...")
    candidates = await scrape_facebook_page_photos(page_url, limit=limit)
    add_log("info", f"Cloud scraper opened {page_url}, found {len(candidates)} images")
    uploaded_count = 0

    for item in candidates:
        if uploaded_count >= limit:
            break
        img_url = item["url"]
        stable_path = img_url.split("?")[0]

        try:
            req = urllib.request.Request(img_url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw_bytes = resp.read()
            if len(raw_bytes) < 8192:
                continue

            with Image.open(io.BytesIO(raw_bytes)) as im:
                if im.width < 180 or im.height < 180:
                    continue
                rgb_img = im.convert("RGB")
                # Perceptual visual deduplication (dHash) so identical photos are never uploaded twice
                source_hash = compute_dhash(rgb_img)
                if source_hash in existing_hashes:
                    continue

                # Preserve full original frame & aspect ratio; erase overlaid text/emojis
                cleaned = erase_text_and_emojis(rgb_img)
                if cleaned is None:
                    continue
                enhanced = enhance_to_hd(cleaned, min_width=1080)

                buf = io.BytesIO()
                enhanced.save(buf, format="JPEG", quality=93, optimize=True, subsampling=0)
                jpeg_bytes = buf.getvalue()

            r2_key = f"fb-safe-photos/{source_hash}.jpg"
            r2_url = upload_bytes_to_r2(settings, r2_key, jpeg_bytes, "image/jpeg")

            sb_fetch(
                "fb_collected_photos",
                "POST",
                {
                    "source_page_url": page_url,
                    "r2_url": r2_url,
                    "r2_key": r2_key,
                    "source_hash": source_hash,
                    "used_in_reel": False,
                },
            )
            existing_hashes.add(source_hash)
            uploaded_count += 1
            print(f"[FB_PHOTOS] Uploaded to R2: {r2_key} ({enhanced.width}x{enhanced.height})")
        except Exception as exc:
            print(f"[FB_PHOTOS] Skipped {stable_path}: {exc}")

    add_log("success", f"Uploaded {uploaded_count} photos to R2 from {page_url}")
    return uploaded_count


def _parse_iso(ts: str | None) -> datetime.datetime | None:
    if not ts:
        return None
    try:
        return datetime.datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except Exception:
        return None


async def main():
    limit = 10
    if "--limit" in sys.argv:
        idx = sys.argv.index("--limit")
        if idx + 1 < len(sys.argv):
            limit = max(1, int(sys.argv[idx + 1]))

    is_cron = "--cron" in sys.argv
    all_saved = "--all-saved" in sys.argv

    cli_url = None
    if "--url" in sys.argv:
        idx = sys.argv.index("--url")
        if idx + 1 < len(sys.argv):
            cli_url = sys.argv[idx + 1].strip()

    settings_rows = sb_fetch(
        "automation_settings?id=eq.1&select=fb_photo_scrape_url,fb_photo_sources,fb_photo_auto_enabled,fb_photo_interval_hours,fb_photo_last_run_at&limit=1"
    ) or []
    settings = settings_rows[0] if settings_rows else {}

    if is_cron:
        if not settings.get("fb_photo_auto_enabled"):
            print("[FB_PHOTOS] Hourly cron skipped (fb_photo_auto_enabled is OFF).")
            return
        interval_hours = max(1, int(settings.get("fb_photo_interval_hours") or 6))
        last_run = _parse_iso(settings.get("fb_photo_last_run_at"))
        if last_run is not None:
            elapsed_hours = (datetime.datetime.now(datetime.timezone.utc) - last_run).total_seconds() / 3600.0
            if elapsed_hours < interval_hours - 0.15:
                print(f"[FB_PHOTOS] Hourly cron skipped ({elapsed_hours:.2f}/{interval_hours}h elapsed).")
                return
        all_saved = True

    urls: list[str] = []
    if cli_url and not all_saved:
        urls = [u.strip() for u in cli_url.replace("\n", ",").split(",") if u.strip()]
    else:
        saved = settings.get("fb_photo_sources") or []
        if isinstance(saved, list):
            urls = [str(u).strip() for u in saved if str(u).strip()]
        if not urls:
            pending = (settings.get("fb_photo_scrape_url") or "").strip()
            if pending:
                urls = [pending]

    if not urls:
        print("No Facebook Page URLs configured in fb_photo_sources or --url.")
        return

    try:
        total_uploaded = 0
        for u in urls:
            total_uploaded += await collect_and_upload_fb_photos(u, limit=limit)
        sb_fetch(
            "automation_settings?id=eq.1",
            "PATCH",
            {"fb_photo_last_run_at": datetime.datetime.now(datetime.timezone.utc).isoformat()},
        )
        add_log("success", f"Cloud photo collector finished: {total_uploaded} total photos uploaded across {len(urls)} source(s).")
    except Exception as exc:
        add_log("error", f"Cloud photo collection failed: {exc}")
        raise
    finally:
        try:
            sb_fetch("automation_settings?id=eq.1", "PATCH", {"fb_photo_scrape_url": ""})
        except Exception:
            pass


if __name__ == "__main__":
    asyncio.run(main())
