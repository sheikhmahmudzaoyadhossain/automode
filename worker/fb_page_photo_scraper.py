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

from collect_safe_photos import _load_env
from reel_maker import BASE_DIR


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
    clean_ct = (content_type or "application/octet-stream").split(";")[0].strip() or "application/octet-stream"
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
        f"content-type:{clean_ct}\n"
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
            "Content-Type": clean_ct,
            "Cache-Control": "public, max-age=31536000",
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
            "Authorization": auth_header,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            if resp.status not in (200, 201, 204):
                raise RuntimeError(f"R2 upload returned status {resp.status} for {endpoint}/{bucket}/{clean_key}")
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:500]
        except Exception:
            pass
        raise RuntimeError(f"R2 PUT HTTP {exc.code} ({endpoint}/{bucket}/{clean_key}): {body or exc.reason}") from exc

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
        await page.goto(base_url, wait_until="domcontentloaded", timeout=35000)
        await asyncio.sleep(2.2)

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


async def scrape_instagram_photos(page_url: str, limit: int = 15) -> list[dict]:
    """Scrape post/reel photos from an Instagram profile or reels URL using worker/.ig_profile/."""
    from playwright.async_api import async_playwright

    ig_profile_dir = Path(__file__).resolve().parent / ".ig_profile"
    collected: list[dict] = []
    seen_paths: set[str] = set()

    async with async_playwright() as pw:
        browser = None
        if ig_profile_dir.exists():
            context = await pw.chromium.launch_persistent_context(
                user_data_dir=str(ig_profile_dir),
                headless=True,
                viewport={"width": 1280, "height": 900},
                args=["--disable-blink-features=AutomationControlled"],
                ignore_default_args=["--enable-automation"],
            )
        else:
            browser = await pw.chromium.launch(headless=True)
            context = await browser.new_context(
                viewport={"width": 1280, "height": 900},
                user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            )

        try:
            page = context.pages[0] if context.pages else await context.new_page()
            await page.goto(page_url, wait_until="domcontentloaded", timeout=35000)
            await asyncio.sleep(2.5)

            for _ in range(5):
                imgs = await page.evaluate(
                    """() => {
                        const out = [];
                        for (const img of document.querySelectorAll('main img, article img')) {
                            const src = img.currentSrc || img.src || '';
                            if (!src || !src.startsWith('http')) continue;
                            const alt = (img.alt || '').toLowerCase();
                            if (alt.includes('profile picture')) continue;
                            const rect = img.getBoundingClientRect();
                            if (rect.width < 120 || rect.height < 120) continue;
                            out.push(src);
                        }
                        return out;
                    }"""
                )
                for src in imgs:
                    clean_path = src.split("?")[0]
                    if clean_path in seen_paths:
                        continue
                    seen_paths.add(clean_path)
                    collected.append({"url": src, "is_reel_thumb": "/reels" in page_url.lower()})
                    if len(collected) >= limit:
                        return collected

                await page.evaluate("window.scrollBy(0, 1100)")
                await asyncio.sleep(1.2)
        finally:
            try:
                await context.close()
            except Exception:
                pass
            if browser:
                try:
                    await browser.close()
                except Exception:
                    pass

    return collected


async def scrape_social_media_photos(page_url: str, limit: int = 15) -> list[dict]:
    if "instagram.com" in page_url.lower():
        return await scrape_instagram_photos(page_url, limit=limit)
    return await scrape_facebook_page_photos(page_url, limit=limit)


async def collect_and_upload_fb_photos(page_url: str, limit: int = 15) -> int:
    """Deprecated local cleaner path — forwards directly to Gemini 2-version collector."""
    rows = sb_fetch("automation_settings?id=eq.1&select=*&limit=1") or []
    if rows and rows[0].get("social_media_master_enabled") is False:
        add_log("info", "Photo collection skipped: Social Media Master Automation is OFF.")
        return 0
    from collect_and_enhance_safe_photos import collect_and_enhance

    return await collect_and_enhance([page_url], limit_per_page=limit)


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

    settings_rows = sb_fetch("automation_settings?id=eq.1&select=*&limit=1") or []
    settings = settings_rows[0] if settings_rows else {}

    if settings.get("social_media_master_enabled") is False:
        print("[FB_PHOTOS] Skipped (social_media_master_enabled is OFF).", flush=True)
        add_log("info", "Photo scraper skipped: Social Media Master Automation is OFF.")
        return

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
