"""
Automated Multi-Page Facebook Photo Collector + Strict Deduplication + Gemini 2-Version Enhancer
Supports BOTH:
  1. Gemini Web Mode (`GEMINI_ENHANCE_MODE=web` or `auto` without API key):
     Automates https://gemini.google.com/app using persistent Playwright profile
     (`worker/.gemini_web_profile/`) — zero API billing required.
  2. Gemini API Mode (`GEMINI_ENHANCE_MODE=api` or `auto` with billed GEMINI_API_KEY):
     Calls `gemini-2.5-flash-image` via `google-genai` SDK.

Saves both `<base> - ভার্সন 1.jpg` and `<base> - ভার্সন 2.jpg` directly into `safe_photos/`
and runs `sync_safe_photos()` so they sync to R2 + Supabase (`safe_photos_sync`).

Run:
  python worker/collect_and_enhance_safe_photos.py --login        # Sign into Google once
  python worker/collect_and_enhance_safe_photos.py --limit 2      # Collect & enhance 2 pairs
  python worker/collect_and_enhance_safe_photos.py --mode web     # Force Gemini Web mode
"""
import asyncio
import base64
import datetime
import io
import json
import os
import re
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from PIL import Image

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from fb_page_photo_scraper import add_log, compute_dhash, sb_fetch, scrape_social_media_photos
from reel_maker import BASE_DIR
from sync_safe_photos import SAFE_PHOTOS_ROOT, sync_safe_photos

GEMINI_WEB_PROFILE = BASE_DIR / "worker" / ".gemini_web_profile"
SEEN_REGISTRY_PATH = SAFE_PHOTOS_ROOT / ".seen_hashes.json"
MEDIA_ID_RE = re.compile(r"(\d{10,})_")
CHOBI_NUM_RE = re.compile(r"^ছবি\s+(\d+)\s*[-–—]", re.IGNORECASE)

V1_PROMPT = (
    "Restore and enhance this photo into a crisp, high-definition 9:16 vertical portrait photograph. "
    "Keep the exact person, facial identity, hair, expression, outfit, pose, and natural setting intact. "
    "Completely remove any overlaid text, Bangla or English captions, emojis, stickers, watermarks, "
    "logos, and black or blurred letterbox borders. Generate and output only the clean realistic image."
)

V2_PROMPT = (
    "Create an enhanced high-definition 9:16 vertical portrait variation of this exact person. "
    "Strictly preserve the person's exact face, eyes, hair, expression, outfit, and pose, while "
    "upgrading the lighting and refining the background into a clean, matching aesthetic natural or "
    "studio setting. Generate and output only the clean realistic image with zero text, emojis, or borders."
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
    return key


def _resolve_enhance_mode(settings: dict, cli_mode: str | None = None) -> tuple[str, str]:
    """Return (mode: 'web'|'api', api_key)."""
    mode = (cli_mode or os.environ.get("GEMINI_ENHANCE_MODE") or "auto").strip().lower()
    api_key = _get_gemini_api_key(settings)
    if mode == "web":
        return "web", api_key
    if mode == "api":
        if not api_key:
            raise RuntimeError("GEMINI_ENHANCE_MODE=api requires GEMINI_API_KEY.")
        return "api", api_key
    # auto mode: use api if key is set, else web
    return ("api" if api_key else "web"), api_key


def _generate_gemini_api_version(client, source_jpeg: bytes, prompt: str, retries: int = 2) -> Image.Image:
    """Call gemini-2.5-flash-image via google-genai SDK."""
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
                    return Image.open(io.BytesIO(part.inline_data.data)).convert("RGB")
            raise RuntimeError("Gemini API response contained no image part.")
        except Exception as exc:
            last_err = exc
            if attempt < retries and "429" not in str(exc):
                wait_s = 4 * (attempt + 1)
                print(f"[GEMINI-API] Retry {attempt + 1}/{retries} after {wait_s}s ({exc})", flush=True)
                time.sleep(wait_s)
    raise RuntimeError(f"Gemini API failed: {last_err}")


async def _find_prompt_box(page, timeout_ms: int = 8000):
    selectors = [
        'div.ql-editor[contenteditable="true"]',
        'rich-textarea div[contenteditable="true"]',
        'div[role="textbox"][contenteditable="true"]',
    ]
    for sel in selectors:
        try:
            loc = page.locator(sel).first
            if await loc.is_visible(timeout=timeout_ms):
                return loc
        except Exception:
            continue
    return None


async def _launch_chrome_context(pw, headless: bool):
    """Launch persistent Chrome context with anti-automation flags, falling back to Chromium."""
    GEMINI_WEB_PROFILE.mkdir(parents=True, exist_ok=True)
    common_kwargs = {
        "user_data_dir": str(GEMINI_WEB_PROFILE),
        "headless": headless,
        "viewport": {"width": 1280, "height": 900},
        "args": ["--disable-blink-features=AutomationControlled"],
        "ignore_default_args": ["--enable-automation"],
    }
    try:
        return await pw.chromium.launch_persistent_context(channel="chrome", **common_kwargs)
    except Exception:
        return await pw.chromium.launch_persistent_context(**common_kwargs)


async def _ensure_gemini_web_session(pw, force_login: bool = False):
    """Launch persistent Gemini Web profile, falling back to non-headless login if needed."""
    headless = not force_login

    context = await _launch_chrome_context(pw, headless=headless)
    page = context.pages[0] if context.pages else await context.new_page()
    await page.goto("https://gemini.google.com/app", wait_until="domcontentloaded", timeout=45000)
    await asyncio.sleep(3)

    logged_in = ("accounts.google.com" not in page.url) and (await _find_prompt_box(page, timeout_ms=5000) is not None)
    if logged_in and not force_login:
        return context, page

    if headless:
        await context.close()
        if os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"):
            raise RuntimeError("Gemini Web session is not logged in (cannot open interactive login in CI).")
        print("[GEMINI-WEB] No active Google session detected — opening Chrome for one-time login...", flush=True)
        context = await _launch_chrome_context(pw, headless=False)
        page = context.pages[0] if context.pages else await context.new_page()
        await page.goto("https://gemini.google.com/app", wait_until="domcontentloaded", timeout=45000)

    print("[GEMINI-WEB] Please sign into your Google account in the opened Chrome window...", flush=True)
    warned_block = False
    for _ in range(90):
        await asyncio.sleep(2)
        if "accounts.google.com" not in page.url and await _find_prompt_box(page, timeout_ms=1200) is not None:
            print("[GEMINI-WEB] Google login detected and saved to worker/.gemini_web_profile/!", flush=True)
            await asyncio.sleep(2)
            return context, page

        if not warned_block and "accounts.google.com" in page.url:
            try:
                body_txt = (await page.locator("body").inner_text(timeout=500)).lower()
                if "may not be secure" in body_txt or "couldn't sign you in" in body_txt:
                    warned_block = True
                    print(
                        "\n[GEMINI-WEB] Google blocked sign-in in the Playwright-launched window.\n"
                        "TIP: Close this window and sign into https://gemini.google.com/app once using normal Chrome:\n"
                        f'  chrome.exe --user-data-dir="{GEMINI_WEB_PROFILE}" https://gemini.google.com/app\n'
                        "Once signed in there, close Chrome and re-run collect_and_enhance_safe_photos.py!\n",
                        flush=True,
                    )
                    if force_login:
                        await context.close()
                        return None, None
            except Exception:
                pass

    await context.close()
    if force_login:
        print("[GEMINI-WEB] Login window timed out. Re-run --login or sign in with normal Chrome using --user-data-dir.", flush=True)
        return None, None
    raise RuntimeError("Timed out waiting for Google login in Gemini Web.")


async def _try_set_file_input(page, local_img_path: str) -> bool:
    """Try setting files on any attached input[type='file'] on the page or inside child frames."""
    for target in [page, *page.frames]:
        try:
            fi = target.locator('input[type="file"]').first
            if await fi.count() > 0:
                await fi.set_input_files(local_img_path)
                await asyncio.sleep(2.5)
                return True
        except Exception:
            continue
    return False


async def _upload_image_to_gemini_web(page, local_img_path: str) -> None:
    """Wait for composer, open upload menu if needed, and attach a local image to Gemini Web."""
    prompt_box = await _find_prompt_box(page, timeout_ms=15000)
    if not prompt_box:
        raise RuntimeError(f"Gemini Web composer not ready (url={page.url}).")

    if await _try_set_file_input(page, local_img_path):
        return

    upload_triggers = [
        'button[aria-label*="Upload" i]',
        'button[aria-label*="Add file" i]',
        'button[aria-label*="Attach" i]',
        'button[aria-label*="Insert" i]',
        'button[aria-label*="Open upload" i]',
        'button[aria-label*="Add" i]',
        'button[mattooltip*="Upload" i]',
        'button[mattooltip*="Add" i]',
        'input-area-v2 button[aria-label]',
        'button:has-text("+")',
    ]
    menu_item_selectors = [
        'button:has-text("Upload files")',
        'div[role="menuitem"]:has-text("Upload files")',
        'button:has-text("Upload image")',
        'div[role="menuitem"]:has-text("Upload image")',
        'button:has-text("Upload")',
        'div[role="menuitem"]:has-text("Upload")',
        'button:has-text("Image")',
        'div[role="menuitem"]:has-text("Image")',
        'button:has-text("Files")',
        'div[role="menuitem"]:has-text("Files")',
    ]

    for sel in upload_triggers:
        try:
            btn = page.locator(sel).first
            if not await btn.is_visible(timeout=1500):
                continue

            # Case A: Trigger itself opens native file chooser directly
            try:
                async with page.expect_file_chooser(timeout=2000) as fc_info:
                    await btn.click()
                fc = await fc_info.value
                await fc.set_files(local_img_path)
                await asyncio.sleep(2.5)
                return
            except Exception:
                pass

            # Case B: Clicking trigger injected <input type="file">
            if await _try_set_file_input(page, local_img_path):
                return

            # Case C: Trigger opened a dropdown menu with Upload / Files / Image item
            for msel in menu_item_selectors:
                try:
                    mitem = page.locator(msel).first
                    if not await mitem.is_visible(timeout=1000):
                        continue
                    try:
                        async with page.expect_file_chooser(timeout=4000) as fc_info:
                            await mitem.click()
                        fc = await fc_info.value
                        await fc.set_files(local_img_path)
                        await asyncio.sleep(2.5)
                        return
                    except Exception:
                        if await _try_set_file_input(page, local_img_path):
                            return
                except Exception:
                    continue

            await page.keyboard.press("Escape")
        except Exception:
            continue

    # Build diagnostic summary of visible buttons/inputs/frames for debugging
    try:
        diag = await page.evaluate(
            """() => {
                const btns = Array.from(document.querySelectorAll('button')).slice(0, 25).map(b => ({
                    aria: b.getAttribute('aria-label') || '',
                    tip: b.getAttribute('mattooltip') || '',
                    txt: (b.innerText || '').trim().slice(0, 30),
                })).filter(x => x.aria || x.tip || x.txt);
                const inputs = Array.from(document.querySelectorAll('input')).map(i => i.type);
                return { btns, inputs };
            }"""
        )
    except Exception:
        diag = {}

    raise RuntimeError(
        f"Could not locate file upload input on gemini.google.com/app (url={page.url}, frames={len(page.frames)}, diag={diag})."
    )


async def _decode_image_src(page, target_src: str) -> Image.Image | None:
    """Decode http(s), data:image/, or blob: URL to PIL Image, falling back to element screenshot."""
    if target_src.startswith("data:image/") and "," in target_src:
        raw_bytes = base64.b64decode(target_src.split(",", 1)[1])
        return Image.open(io.BytesIO(raw_bytes)).convert("RGB")

    if target_src.startswith("blob:"):
        try:
            data_url = await page.evaluate(
                """async (src) => {
                    const res = await fetch(src);
                    const blob = await res.blob();
                    return await new Promise((resolve, reject) => {
                        const r = new FileReader();
                        r.onloadend = () => resolve(r.result);
                        r.onerror = reject;
                        r.readAsDataURL(blob);
                    });
                }""",
                target_src,
            )
            if isinstance(data_url, str) and "," in data_url:
                raw_bytes = base64.b64decode(data_url.split(",", 1)[1])
                return Image.open(io.BytesIO(raw_bytes)).convert("RGB")
        except Exception:
            pass

    for req_ctx in (page.context.request, page.request):
        try:
            resp = await req_ctx.get(
                target_src,
                headers={"Referer": "https://gemini.google.com/"},
                timeout=30000,
            )
            if resp.ok:
                raw_bytes = await resp.body()
                if len(raw_bytes) > 1024:
                    return Image.open(io.BytesIO(raw_bytes)).convert("RGB")
        except Exception:
            continue

    # Element screenshot fallback
    try:
        for sel in (
            'model-response generated-image img',
            'generated-image img',
            'model-response img',
        ):
            loc = page.locator(sel).last
            if await loc.is_visible(timeout=1500):
                box = await loc.bounding_box()
                if box and box["width"] >= 128 and box["height"] >= 128:
                    shot_bytes = await loc.screenshot()
                    return Image.open(io.BytesIO(shot_bytes)).convert("RGB")
    except Exception:
        pass
    return None


async def _extract_latest_generated_image(page, prev_srcs: set[str], timeout_s: int = 140) -> Image.Image:
    """Wait up to timeout_s for a new generated image/canvas/download in the latest assistant turn."""
    poll_interval = 2
    steps = max(1, timeout_s // poll_interval)
    for step in range(1, steps + 1):
        await asyncio.sleep(poll_interval)
        elapsed = step * poll_interval
        if elapsed % 16 == 0:
            print(f"[GEMINI-WEB] Waiting for generated image... ({elapsed}s/{timeout_s}s)", flush=True)

        # 1. Check new <img> in latest assistant turn or anywhere new on page (>=128px)
        candidates = await page.evaluate(
            r"""() => {
                const turns = document.querySelectorAll('model-response, [data-message-author-role="model"], .response-container');
                const root = turns.length > 0 ? turns[turns.length - 1] : document;
                const imgs = Array.from(root.querySelectorAll('img'));
                const out = [];
                for (const img of imgs) {
                    const src = img.currentSrc || img.src || '';
                    if (!src) continue;
                    if (!/^(https?:|data:image\/|blob:)/i.test(src)) continue;
                    const rect = img.getBoundingClientRect();
                    const nw = img.naturalWidth || 0;
                    const nh = img.naturalHeight || 0;
                    if ((nw >= 128 && nh >= 128) || (rect.width >= 128 && rect.height >= 128)) {
                        out.push(src);
                    }
                }
                return out;
            }"""
        )
        new_srcs = [s for s in candidates if s not in prev_srcs]
        if new_srcs:
            decoded = await _decode_image_src(page, new_srcs[-1])
            if decoded is not None:
                return decoded

        # 2. Check <canvas> inside latest assistant turn
        canvas_data = await page.evaluate(
            """() => {
                const turns = document.querySelectorAll('model-response, [data-message-author-role="model"], generated-image');
                const root = turns.length > 0 ? turns[turns.length - 1] : document;
                for (const c of root.querySelectorAll('canvas')) {
                    if (c.width >= 128 && c.height >= 128) {
                        try { return c.toDataURL('image/png'); } catch (e) {}
                    }
                }
                return null;
            }"""
        )
        if isinstance(canvas_data, str) and "," in canvas_data:
            raw_bytes = base64.b64decode(canvas_data.split(",", 1)[1])
            return Image.open(io.BytesIO(raw_bytes)).convert("RGB")

        # 3. Near end of wait: try Download button or visible container screenshot fallback
        if elapsed >= timeout_s - 10:
            try:
                dl_btn = page.locator('model-response button[aria-label*="Download" i], generated-image button[aria-label*="Download" i]').last
                if await dl_btn.is_visible(timeout=1000):
                    async with page.expect_download(timeout=8000) as dl_info:
                        await dl_btn.click()
                    dl = await dl_info.value
                    dl_path = await dl.path()
                    if dl_path and os.path.exists(dl_path):
                        with Image.open(dl_path) as im:
                            return im.convert("RGB")
            except Exception:
                pass

    raise RuntimeError(f"Timed out waiting for Gemini Web generated image after {timeout_s}s.")


async def _submit_gemini_prompt(page, box, prompt_text: str) -> None:
    await box.click()
    await box.fill(prompt_text)
    await asyncio.sleep(0.4)
    await page.keyboard.press("Enter")
    await asyncio.sleep(1.0)
    try:
        send_btn = page.locator('button[aria-label*="Send" i]').first
        if await send_btn.is_visible(timeout=800) and not await send_btn.is_disabled():
            await send_btn.click()
    except Exception:
        pass


async def _generate_gemini_web_pair(page, source_jpeg: bytes) -> tuple[Image.Image, Image.Image]:
    """Automate https://gemini.google.com/app to produce clean 9:16 v1 & v2 images."""
    tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False)
    tmp.write(source_jpeg)
    tmp.close()

    try:
        # Start fresh chat for clean context
        await page.goto("https://gemini.google.com/app", wait_until="domcontentloaded", timeout=45000)
        await asyncio.sleep(2.5)

        await _upload_image_to_gemini_web(page, tmp.name)

        prev_srcs = set(
            await page.evaluate(
                """() => Array.from(document.querySelectorAll('img')).map(i => i.currentSrc || i.src || '').filter(Boolean)"""
            )
        )

        # Version 1
        print("[GEMINI-WEB] Generating ভার্সন 1 (HD restoration)...", flush=True)
        box = await _find_prompt_box(page, timeout_ms=8000)
        if not box:
            raise RuntimeError("Gemini Web prompt box not found for Version 1.")
        await _submit_gemini_prompt(page, box, V1_PROMPT)
        v1_img = await _extract_latest_generated_image(page, prev_srcs, timeout_s=140)

        prev_srcs.update(
            await page.evaluate(
                """() => Array.from(document.querySelectorAll('img')).map(i => i.currentSrc || i.src || '').filter(Boolean)"""
            )
        )

        # Version 2 (in same chat to preserve exact person/face/outfit consistency)
        print("[GEMINI-WEB] Generating ভার্সন 2 (refined background/lighting variation)...", flush=True)
        box2 = await _find_prompt_box(page, timeout_ms=8000)
        if not box2:
            raise RuntimeError("Gemini Web prompt box not found for Version 2.")
        await _submit_gemini_prompt(page, box2, V2_PROMPT)
        v2_img = await _extract_latest_generated_image(page, prev_srcs, timeout_s=140)

        return v1_img, v2_img
    finally:
        if os.path.exists(tmp.name):
            os.remove(tmp.name)


async def collect_and_enhance(page_urls: list[str], limit_per_page: int = 2, cli_mode: str | None = None) -> int:
    from playwright.async_api import async_playwright

    SAFE_PHOTOS_ROOT.mkdir(parents=True, exist_ok=True)
    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1") or []
    if not settings_rows:
        raise RuntimeError("automation_settings (id=1) not found.")
    settings = settings_rows[0]

    if settings.get("social_media_master_enabled") is False:
        add_log("info", "Collect & Send skipped: Social Media Master Automation is OFF.")
        print("[COLLECT] Skipped (social_media_master_enabled is OFF).", flush=True)
        return 0

    mode, api_key = _resolve_enhance_mode(settings, cli_mode)
    print(f"[COLLECT] Enhance mode: {mode.upper()} (batch limit={limit_per_page}/page)", flush=True)

    api_client = None
    if mode == "api":
        from google import genai
        api_client = genai.Client(api_key=api_key)

    reg = _load_seen_registry()
    seen_urls = set(reg["urls"])
    seen_media_ids = set(reg["media_ids"])
    seen_dhashes = set(reg["dhashes"])

    sync_rows = sb_fetch("safe_photos_sync?select=filename") or []
    remote_names = {r["filename"] for r in sync_rows if r.get("filename")}
    next_idx = _next_chobi_index(remote_names)

    total_pairs_created = 0
    web_pw = None
    web_ctx = None
    web_page = None

    try:
        for raw_url in page_urls:
            page_url = _normalize_fb_url(raw_url)
            if not page_url:
                continue

            add_log("info", f"Collect & Send ({mode}): scanning {page_url}...")
            try:
                candidates = await scrape_social_media_photos(page_url, limit=limit_per_page * 3)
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
                    req = urllib.request.Request(
                        img_url,
                        headers={
                            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                            "Referer": page_url,
                            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                        },
                    )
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

                    v1_img = v2_img = None
                    if mode == "api" and api_client is not None:
                        try:
                            print(f"[GEMINI-API] Generating v1 & v2 for ছবি {next_idx} (dHash={dhash})...", flush=True)
                            v1_img = _generate_gemini_api_version(api_client, src_jpeg, V1_PROMPT)
                            time.sleep(2.5)
                            v2_img = _generate_gemini_api_version(api_client, src_jpeg, V2_PROMPT)
                            time.sleep(2.5)
                        except Exception as api_exc:
                            if cli_mode != "api":
                                print(f"[GEMINI-API] Falling back to Gemini Web ({api_exc})", flush=True)
                                mode = "web"
                            else:
                                raise

                    if mode == "web":
                        if web_page is None:
                            web_pw = await async_playwright().start()
                            web_ctx, web_page = await _ensure_gemini_web_session(web_pw, force_login=False)
                        v1_img, v2_img = await _generate_gemini_web_pair(web_page, src_jpeg)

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
                    print(f"[COLLECT] Saved pair: {v1_path.name} & {v2_path.name}", flush=True)
                except Exception as exc:
                    print(f"[COLLECT] Skipped {clean_url}: {exc}", flush=True)

            add_log("success", f"Collect & Send: created {created_for_page} pair(s) from {page_url}.")
    finally:
        if web_ctx is not None:
            await web_ctx.close()
        if web_pw is not None:
            await web_pw.stop()

    if total_pairs_created > 0:
        sync_stats = sync_safe_photos()
        add_log("success", f"Two-way sync complete after Gemini enhancement: {sync_stats}")

    return total_pairs_created


async def watch_loop(limit: int = 2, cli_mode: str | None = None):
    """Poll Supabase for mobile/desktop Collect & Send jobs and Safe Photos Sync requests."""
    print(f"[WATCH] Listening for Collect & Send and Safe Photos Sync triggers (limit={limit})...", flush=True)
    while True:
        try:
            rows = sb_fetch("automation_settings?id=eq.1&limit=1") or []
            settings = rows[0] if rows else {}

            if settings.get("safe_photos_sync_requested"):
                try:
                    stats = sync_safe_photos()
                    add_log("success", f"Local safe_photos/ two-way sync complete: {stats}")
                except Exception as sync_exc:
                    add_log("warn", f"Local safe_photos/ sync warning: {sync_exc}")
                finally:
                    try:
                        sb_fetch("automation_settings?id=eq.1", "PATCH", {"safe_photos_sync_requested": False})
                    except Exception:
                        pass

            pending_raw = (settings.get("fb_photo_scrape_url") or "").strip()
            if pending_raw:
                urls = [u.strip() for u in pending_raw.replace("\n", ",").split(",") if u.strip()]
                if urls:
                    print(f"[WATCH] Picked up Collect & Send job for {len(urls)} source(s)...", flush=True)
                    try:
                        await collect_and_enhance(urls, limit_per_page=limit, cli_mode=cli_mode)
                        sb_fetch(
                            "automation_settings?id=eq.1",
                            "PATCH",
                            {"fb_photo_last_run_at": datetime.datetime.now(datetime.timezone.utc).isoformat()},
                        )
                    except Exception as job_exc:
                        add_log("error", f"Collect & Send (PC worker) failed: {job_exc}")
                    finally:
                        try:
                            sb_fetch("automation_settings?id=eq.1", "PATCH", {"fb_photo_scrape_url": ""})
                        except Exception:
                            pass
        except Exception as poll_exc:
            print(f"[WATCH] Poll warning: {poll_exc}", flush=True)

        await asyncio.sleep(5)


async def main():
    if "--login" in sys.argv:
        from playwright.async_api import async_playwright
        async with async_playwright() as pw:
            ctx, _ = await _ensure_gemini_web_session(pw, force_login=True)
            if ctx is not None:
                await ctx.close()
        return

    limit = 2
    if "--limit" in sys.argv:
        idx = sys.argv.index("--limit")
        if idx + 1 < len(sys.argv):
            limit = max(1, int(sys.argv[idx + 1]))

    cli_mode = None
    if "--mode" in sys.argv:
        idx = sys.argv.index("--mode")
        if idx + 1 < len(sys.argv):
            cli_mode = sys.argv[idx + 1].strip().lower()

    if "--watch" in sys.argv:
        await watch_loop(limit=limit, cli_mode=cli_mode)
        return

    cli_urls: list[str] = []
    if "--urls" in sys.argv:
        idx = sys.argv.index("--urls")
        if idx + 1 < len(sys.argv):
            cli_urls = [u.strip() for u in sys.argv[idx + 1].replace("\n", ",").split(",") if u.strip()]

    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1") or []
    settings = settings_rows[0] if settings_rows else {}

    if "--cron" in sys.argv and not settings.get("fb_photo_auto_enabled"):
        print("[COLLECT] Cron skipped (fb_photo_auto_enabled is OFF).", flush=True)
        return

    urls = cli_urls
    if not urls:
        pending = (settings.get("fb_photo_scrape_url") or "").strip()
        if pending:
            urls = [u.strip() for u in pending.replace("\n", ",").split(",") if u.strip()]
    if not urls:
        saved = settings.get("fb_photo_sources") or []
        if isinstance(saved, list):
            urls = [str(u).strip() for u in saved if str(u).strip()]

    if not urls:
        print("No Facebook Page URLs provided (--urls) or saved in fb_photo_sources.", flush=True)
        return

    try:
        await collect_and_enhance(urls, limit_per_page=limit, cli_mode=cli_mode)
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
