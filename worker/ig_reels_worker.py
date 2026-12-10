"""
Automated Instagram Reels Publisher (Playwright Persistent Profile)
Mirrors fb_reels_worker.py:
  1. Read settings from AutoMode Supabase (ig_reels_enabled, ig_reels_source, ig_profile_url).
  2. Pick the next unposted SFW image/pair via pick_next_image(), skipping source_key in ig_reels_history.
  3. Render a 1080x1920 9s MP4 Reel via reel_maker.create_reel().
  4. Launch Playwright with worker/.ig_profile, open Instagram Create modal, upload .mp4,
     paste caption + hashtags, and share.
  5. Log to ig_reels_history + automation_logs and clean up temp .mp4.

Run:
  python worker/ig_reels_worker.py            # Respects ig_reels_enabled
  python worker/ig_reels_worker.py --force    # Run even if toggle is OFF (Manual Post)
  python worker/ig_reels_worker.py --dry-run  # Render 1 sample Reel locally without publishing
  python worker/ig_reels_worker.py --login    # Open persistent Chrome profile to log into Instagram
"""
import asyncio
import os
import random
import sys
import tempfile
import urllib.parse
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from fb_reels_worker import (
    BRIDGE_BASE_URL,
    add_log,
    create_safe_short_link,
    pick_next_image,
    sb_fetch,
)
from hashtag_engine import append_hashtags_to_caption
from ig_session_init import has_ig_session, launch_ig_context, main as ig_login_main
from reel_maker import create_reel

PROFILE_DIR = WORKER_DIR / ".ig_profile"


def upsert_ig_reel_history(payload: dict) -> None:
    """Insert or update ig_reels_history without relying on on_conflict=source_key."""
    clean_payload = {
        "source_key": payload["source_key"],
        "hook_text": payload.get("hook_text") or "Instagram Reel",
        "first_comment": payload.get("first_comment") or "",
        "reel_url": payload.get("reel_url"),
        "status": payload.get("status") or "published",
        "error_message": payload.get("error_message"),
    }
    encoded_key = urllib.parse.quote(clean_payload["source_key"], safe="")
    try:
        existing = sb_fetch(f"ig_reels_history?source_key=eq.{encoded_key}&select=id&limit=1") or []
        if existing:
            row_id = existing[0]["id"]
            sb_fetch(f"ig_reels_history?id=eq.{row_id}", "PATCH", clean_payload)
        else:
            sb_fetch("ig_reels_history", "POST", clean_payload)
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="replace")
        except Exception:
            pass
        print(f"[IG_REELS] ig_reels_history write HTTP {exc.code}: {err_body}", flush=True)
        add_log("SCHEDULER", "error", f"ig_reels_history write HTTP {exc.code}: {err_body[:200]}")
        raise


async def _human_delay(min_s: float = 0.5, max_s: float = 1.0):
    await asyncio.sleep(random.uniform(min_s, max_s))


async def _safe_count(locator) -> int:
    try:
        return await locator.count()
    except Exception:
        return 0


async def _safe_visible(locator, timeout_ms: int = 2000) -> bool:
    try:
        return await locator.is_visible(timeout=timeout_ms)
    except Exception:
        return False


def _ensure_active_page(context, current_page):
    try:
        if current_page and not current_page.is_closed():
            return current_page
    except Exception:
        pass
    try:
        open_pages = [p for p in context.pages if not p.is_closed()]
        if open_pages:
            return open_pages[-1]
    except Exception:
        pass
    raise RuntimeError("Instagram browser page/context was closed unexpectedly.")


async def _click_first_visible(page, selectors: list[str], timeout_ms: int = 4500) -> bool:
    if page.is_closed():
        return False
    for sel in selectors:
        try:
            loc = page.locator(sel).first
            if await loc.is_visible(timeout=timeout_ms):
                await loc.click()
                return True
        except Exception:
            continue
    return False


async def _is_create_dialog_open(page) -> bool:
    for sel in (
        'div[role="dialog"]:has-text("Create new post")',
        'div[role="dialog"]:has-text("Drag photos and videos here")',
        'div[role="dialog"] button:has-text("Select from computer")',
        'div[role="dialog"] input[type="file"]',
    ):
        if await _safe_visible(page.locator(sel).first, timeout_ms=1000):
            return True
    return False


async def _attach_reel_file(context, page, mp4_path: str):
    """Attach MP4 file reliably via direct input[type=file] or expect_file_chooser fallback."""
    last_err: Exception | None = None
    for attempt in range(2):
        page = _ensure_active_page(context, page)
        try:
            # 1. Try direct input[type="file"] inside dialog first, then page-wide
            for input_sel in ('div[role="dialog"] input[type="file"]', 'form input[type="file"]', 'input[type="file"]'):
                file_input = page.locator(input_sel).first
                if await _safe_count(file_input) > 0:
                    await file_input.set_input_files(mp4_path)
                    await asyncio.sleep(1.5)
                    return page

            # 2. Fallback: click "Select from computer" with expect_file_chooser
            select_btn = None
            for btn_sel in (
                'div[role="dialog"] button:has-text("Select from computer")',
                'div[role="dialog"] button:has-text("Select From Computer")',
                'button:has-text("Select from computer")',
            ):
                loc = page.locator(btn_sel).first
                if await _safe_visible(loc, timeout_ms=3000):
                    select_btn = loc
                    break

            if select_btn is not None:
                async with page.expect_file_chooser(timeout=10000) as fc_info:
                    await select_btn.click()
                fc = await fc_info.value
                await fc.set_files(mp4_path)
                await asyncio.sleep(1.5)
                return page

            last_err = RuntimeError("Could not find file input or 'Select from computer' button in Create modal.")
        except Exception as exc:
            last_err = exc
        await asyncio.sleep(1.0)

    raise RuntimeError(f"Failed to attach video file to Instagram Create modal: {last_err}")


async def _pin_ig_first_comment(page, comment_url: str) -> bool:
    """Wait for the new IG comment row, hover it, open its '...' options button, and click Pin."""
    try:
        await asyncio.sleep(1.5)

        comment_row = None
        for sel in (
            f'ul li:has-text("{comment_url}")',
            f'div:has(> div):has-text("{comment_url}"):has(button, [role="button"])',
        ):
            loc = page.locator(sel).last
            if await _safe_visible(loc, timeout_ms=2500):
                comment_row = loc
                break

        if comment_row is None:
            text_loc = page.get_by_text(comment_url).last
            if await _safe_visible(text_loc, timeout_ms=2500):
                for anc in (
                    'xpath=ancestor::li[1]',
                    'xpath=ancestor::div[.//button or .//*[@role="button"]][1]',
                ):
                    cand = text_loc.locator(anc).first
                    if await _safe_visible(cand, timeout_ms=1500):
                        comment_row = cand
                        break

        if comment_row is not None:
            try:
                await comment_row.scroll_into_view_if_needed()
                await comment_row.hover()
                await asyncio.sleep(0.4)
            except Exception:
                pass

        search_root = comment_row if comment_row is not None else page
        more_clicked = False
        for m_sel in (
            'button:has(svg[aria-label*="Comment options" i])',
            'button:has(svg[aria-label*="More options" i])',
            'button[aria-label*="Comment options" i]',
            '[role="button"]:has(svg[aria-label*="Comment" i])',
            '[role="button"]:has(svg[aria-label*="More" i])',
            '[role="button"]:has(svg)',
        ):
            m_loc = search_root.locator(m_sel).last
            if await _safe_count(m_loc) > 0:
                try:
                    await m_loc.click(timeout=2000)
                    more_clicked = True
                    break
                except Exception:
                    try:
                        await m_loc.click(force=True, timeout=2000)
                        more_clicked = True
                        break
                    except Exception:
                        continue

        if not more_clicked and comment_row is not None:
            trailing_btn = comment_row.locator('button, [role="button"]').last
            if await _safe_count(trailing_btn) > 0:
                try:
                    await trailing_btn.click(force=True, timeout=2000)
                    more_clicked = True
                except Exception:
                    pass

        if not more_clicked:
            add_log("SCHEDULER", "warn", "IG First Comment pin skipped: comment '...' options button not found.")
            return False

        await asyncio.sleep(0.6)
        pin_clicked = await _click_first_visible(
            page,
            [
                'div[role="dialog"] button:has-text("Pin comment")',
                'div[role="dialog"] button:has-text("Pin")',
                'button:has-text("Pin comment")',
                'button:has-text("Pin")',
                'div[role="button"]:has-text("Pin comment")',
                'span:has-text("Pin comment")',
            ],
            timeout_ms=3000,
        )
        if not pin_clicked:
            try:
                await page.keyboard.press("Escape")
            except Exception:
                pass
            add_log("SCHEDULER", "warn", "IG First Comment pin skipped: 'Pin' option not found.")
            return False

        await asyncio.sleep(0.6)
        # Confirm Pin dialog if shown
        await _click_first_visible(
            page,
            [
                'div[role="dialog"] button:has-text("Pin")',
                'button:has-text("Pin")',
            ],
            timeout_ms=2000,
        )
        await asyncio.sleep(0.8)
        add_log("SCHEDULER", "success", "IG First Comment pinned")
        return True
    except Exception as exc:
        add_log("SCHEDULER", "warn", f"IG First Comment pin skipped: {exc}")
        return False


async def publish_ig_reel_playwright(
    mp4_path: str,
    caption: str,
    comment_url: str,
    profile_url: str,
) -> dict:
    from playwright.async_api import async_playwright

    result = {
        "reel_url": None,
        "comment_posted": False,
        "comment_pinned": False,
    }

    async with async_playwright() as pw:
        context = await launch_ig_context(pw, headless=False)
        try:
            page = context.pages[0] if context.pages else await context.new_page()
            await page.goto("https://www.instagram.com/", wait_until="domcontentloaded")
            await _human_delay(1.5, 2.2)

            # Dismiss "Not Now" prompts if present
            await _click_first_visible(
                page,
                [
                    'button:has-text("Not Now")',
                    'button:has-text("Not now")',
                ],
                timeout_ms=2500,
            )

            logged_in = await has_ig_session(context)
            if not logged_in:
                login_field = page.locator('input[name="username"]').first
                if await _safe_visible(login_field, timeout_ms=2000):
                    raise RuntimeError(
                        "Instagram session is not logged in. Run: python worker/ig_session_init.py --login"
                    )

            # Mark session verified in Supabase
            try:
                sb_fetch("automation_settings?id=eq.1", "PATCH", {"ig_session_verified": True})
            except Exception:
                pass

            # Open Create dialog
            if not await _is_create_dialog_open(page):
                opened = await _click_first_visible(
                    page,
                    [
                        'a:has(svg[aria-label="New post"])',
                        'svg[aria-label="New post"]',
                        'a[role="link"]:has-text("Create")',
                        'nav span:has-text("Create")',
                    ],
                    timeout_ms=5000,
                )
                if not opened:
                    raise RuntimeError("Could not locate Instagram 'Create' button.")
                await _human_delay(0.8, 1.4)

                # Only click "Post" submenu if the Create modal hasn't opened yet
                if not await _is_create_dialog_open(page):
                    await _click_first_visible(
                        page,
                        [
                            'a[role="menuitem"]:has-text("Post")',
                            'div[role="menu"] a:has-text("Post")',
                            'div[role="menu"] span:has-text("Post")',
                        ],
                        timeout_ms=2000,
                    )
                    await _human_delay(0.8, 1.2)

            page = _ensure_active_page(context, page)
            add_log("SCHEDULER", "info", "IG Reel [1/5]: modal opened")

            # Upload video file
            page = await _attach_reel_file(context, page, mp4_path)
            add_log("SCHEDULER", "info", "IG Reel [2/5]: file attached")
            await _human_delay(1.8, 2.8)

            # Dismiss "Video posts are now shared as reels" OK modal if shown
            page = _ensure_active_page(context, page)
            await _click_first_visible(
                page,
                ['div[role="dialog"] button:has-text("OK")', 'button:has-text("OK")'],
                timeout_ms=2500,
            )

            # Click Next (Crop -> Edit -> Caption) up to 2 times
            next_clicks = 0
            for _ in range(2):
                page = _ensure_active_page(context, page)
                clicked_next = await _click_first_visible(
                    page,
                    [
                        'div[role="dialog"] button:has-text("Next")',
                        'div[role="dialog"] div[role="button"]:has-text("Next")',
                        'button:has-text("Next")',
                    ],
                    timeout_ms=6000,
                )
                if clicked_next:
                    next_clicks += 1
                    await _human_delay(1.2, 2.0)
            add_log("SCHEDULER", "info", f"IG Reel [3/5]: next/crop/trim ({next_clicks} step(s))")

            # Fill caption
            page = _ensure_active_page(context, page)
            caption_text = f"{caption}\n\n🔗 {comment_url}".strip()
            caption_set = False
            for cap_sel in (
                'div[role="dialog"] div[role="textbox"][contenteditable="true"]',
                'div[role="dialog"] textarea[aria-label*="caption" i]',
                'div[aria-label*="Write a caption" i]',
            ):
                loc = page.locator(cap_sel).first
                try:
                    if await _safe_visible(loc, timeout_ms=4000):
                        await loc.click()
                        await loc.fill(caption_text)
                        caption_set = True
                        break
                except Exception:
                    continue
            add_log("SCHEDULER", "info", f"IG Reel [4/5]: caption & hashtags set (ok={caption_set})")

            await _human_delay(0.8, 1.4)

            # Click Share
            page = _ensure_active_page(context, page)
            shared = await _click_first_visible(
                page,
                [
                    'div[role="dialog"] button:has-text("Share")',
                    'div[role="dialog"] div[role="button"]:has-text("Share")',
                    'button:has-text("Share")',
                ],
                timeout_ms=6000,
            )
            if not shared:
                raise RuntimeError("Could not locate Instagram 'Share' button.")
            add_log("SCHEDULER", "info", "IG Reel [5/5]: share clicked")

            # Wait for share confirmation
            confirmed = False
            for _ in range(45):
                await asyncio.sleep(1.5)
                if page.is_closed():
                    break
                if "/reel/" in page.url or "/p/" in page.url:
                    confirmed = True
                    result["reel_url"] = page.url
                    break
                try:
                    dialog_text = (await page.locator('div[role="dialog"]').first.inner_text(timeout=500)).lower()
                    if (
                        "your reel has been shared" in dialog_text
                        or "your post has been shared" in dialog_text
                        or "reel shared" in dialog_text
                        or "post shared" in dialog_text
                    ):
                        confirmed = True
                        break
                except Exception:
                    pass
                for done_sel in (
                    'span:has-text("Your reel has been shared")',
                    'h2:has-text("Your reel has been shared")',
                    'span:has-text("Your post has been shared")',
                    'h3:has-text("Reel shared")',
                    'h3:has-text("Post shared")',
                ):
                    if await _safe_visible(page.locator(done_sel).first, timeout_ms=350):
                        confirmed = True
                        break
                if confirmed:
                    break

            if confirmed:
                add_log("SCHEDULER", "info", "IG Reel [6/6]: share confirmed (Your reel has been shared)")
                # Close the confirmation modal if still open
                await _click_first_visible(
                    page,
                    [
                        'div[role="dialog"] button[aria-label="Close" i]',
                        'svg[aria-label="Close"]',
                    ],
                    timeout_ms=1500,
                )
                await asyncio.sleep(1.0)
            else:
                add_log("SCHEDULER", "warn", "Instagram share confirmation timed out; checking profile for new reel.")

            # Capture latest reel URL from profile if not already on /reel/ or /p/
            target_profile = profile_url.strip() or "https://www.instagram.com/"
            if not result["reel_url"] and target_profile != "https://www.instagram.com/" and not page.is_closed():
                try:
                    await page.goto(target_profile, wait_until="domcontentloaded")
                    await asyncio.sleep(2.5)
                    reel_link = page.locator('a[href*="/reel/"], a[href*="/p/"]').first
                    if await _safe_count(reel_link) > 0:
                        href = await reel_link.get_attribute("href")
                        if href:
                            result["reel_url"] = (
                                href if href.startswith("http") else f"https://www.instagram.com{href}"
                            )
                except Exception:
                    pass

            # Post first comment link on the published Instagram Reel
            if result["reel_url"] and comment_url and not page.is_closed():
                try:
                    if page.url != result["reel_url"]:
                        await page.goto(result["reel_url"], wait_until="domcontentloaded")
                        await asyncio.sleep(2.5)

                    comment_posted = False
                    for c_sel in (
                        'textarea[aria-label*="Add a comment" i]',
                        'textarea[placeholder*="Add a comment" i]',
                        'input[placeholder*="Add a comment" i]',
                        'div[role="textbox"][aria-label*="Add a comment" i]',
                    ):
                        c_loc = page.locator(c_sel).first
                        if await _safe_visible(c_loc, timeout_ms=3500):
                            await c_loc.click()
                            await asyncio.sleep(0.5)
                            await c_loc.fill(comment_url)
                            await asyncio.sleep(0.5)
                            clicked_post = await _click_first_visible(
                                page,
                                [
                                    'form button:has-text("Post")',
                                    'form div[role="button"]:has-text("Post")',
                                    'button:has-text("Post")',
                                ],
                                timeout_ms=2500,
                            )
                            if not clicked_post:
                                await c_loc.press("Enter")
                            await asyncio.sleep(2.0)
                            comment_posted = True
                            break

                    result["comment_posted"] = comment_posted
                    add_log(
                        "SCHEDULER",
                        "info" if comment_posted else "warn",
                        f"IG First Comment ({comment_url}): {'posted' if comment_posted else 'comment box unavailable'}",
                    )
                    if comment_posted:
                        result["comment_pinned"] = await _pin_ig_first_comment(page, comment_url)
                except Exception as c_exc:
                    add_log("SCHEDULER", "warn", f"IG First Comment skipped: {c_exc}")

            return result
        finally:
            try:
                await context.close()
            except Exception:
                pass


def _find_candidate_by_source_key(source_key: str) -> dict | None:
    """Resolve a specific source_key (e.g. safe_pair:... or safe_photo:...) for targeted IG posting."""
    from fb_reels_worker import (
        SAFE_PHOTOS_DIR,
        SAFE_PHOTOS_ROOT_DIR,
        SITE_BASE_URL,
        _parse_pair_info,
        load_manifest,
        sync_safe_photos,
    )

    try:
        sync_safe_photos()
    except Exception:
        pass

    exts = {".jpg", ".jpeg", ".png", ".webp"}
    manifest = load_manifest()
    all_files: list[Path] = []
    for folder in (SAFE_PHOTOS_ROOT_DIR, SAFE_PHOTOS_DIR):
        if folder.exists():
            all_files.extend(
                sorted(
                    [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in exts],
                    key=lambda p: p.name.lower(),
                )
            )

    if source_key.startswith("safe_pair:"):
        target_base = source_key[len("safe_pair:") :].strip().lower()
        versions: dict[int, Path] = {}
        for p in all_files:
            info = _parse_pair_info(p)
            if info and info[0] == target_base:
                versions[info[1]] = p
        if 1 in versions and 2 in versions:
            p1, p2 = versions[1], versions[2]
            dest_url = (manifest.get(p1.name) or manifest.get(p2.name) or {}).get("destination_url") or SITE_BASE_URL
            return {
                "source_key": source_key,
                "local_image_path": str(p1),
                "image_paths": [str(p1), str(p2)],
                "cleanup_image": False,
                "comment_url": dest_url,
                "image_url": f"{p1.name} + {p2.name}",
            }

    if source_key.startswith("safe_photo:"):
        target_name = source_key[len("safe_photo:") :].strip()
        for p in all_files:
            if p.name == target_name:
                dest_url = (manifest.get(p.name) or {}).get("destination_url") or SITE_BASE_URL
                return {
                    "source_key": source_key,
                    "local_image_path": str(p),
                    "image_paths": [str(p)],
                    "cleanup_image": False,
                    "comment_url": dest_url,
                    "image_url": p.name,
                }

    return None


async def main():
    if "--login" in sys.argv:
        await ig_login_main()
        return

    force = "--force" in sys.argv
    dry_run = "--dry-run" in sys.argv
    target_source_key = ""
    if "--source-key" in sys.argv:
        idx = sys.argv.index("--source-key")
        if idx + 1 < len(sys.argv):
            target_source_key = sys.argv[idx + 1].strip()

    print(
        f"[IG_REELS] [1/5] Loading automation_settings (force={force}, dry_run={dry_run}, source_key={target_source_key or 'auto'})...",
        flush=True,
    )
    settings_rows = sb_fetch("automation_settings?id=eq.1&limit=1")
    if not settings_rows:
        raise RuntimeError("automation_settings (id=1) not found.")
    settings = settings_rows[0]

    if settings.get("social_media_master_enabled") is False and not dry_run:
        msg = "IG Reels skipped: Social Media Master Automation is OFF."
        print(f"[IG_REELS] {msg}", flush=True)
        add_log("SCHEDULER", "info", msg)
        return

    if not settings.get("ig_reels_enabled") and not force and not dry_run:
        print("[IG_REELS] Skipped (ig_reels_enabled is OFF).", flush=True)
        return

    history_rows = sb_fetch("ig_reels_history?select=source_key,status") or []
    posted_keys = {
        r["source_key"]
        for r in history_rows
        if (r.get("status") or "").lower() == "published"
    }

    source_mode = settings.get("ig_reels_source") or "safe_photos"
    if target_source_key:
        candidate = _find_candidate_by_source_key(target_source_key)
        if not candidate:
            add_log("SCHEDULER", "error", f"IG Targeted Post: could not find local/synced photo for {target_source_key}.")
            return
    else:
        print(f"[IG_REELS] [2/5] Fetching next unposted photo (source={source_mode}, posted={len(posted_keys)})...", flush=True)
        candidate = pick_next_image(source_mode, posted_keys)
        if not candidate:
            add_log("SCHEDULER", "info", f"IG Auto-Reels: no unposted SFW images found (source={source_mode}).")
            return

    tmp_mp4 = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
    tmp_mp4.close()

    try:
        print(f"[IG_REELS] [3/5] Rendering 9:16 MP4 Reel into {tmp_mp4.name}...", flush=True)
        reel_meta = create_reel(
            image_paths=candidate.get("image_paths") or [candidate["local_image_path"]],
            output_mp4=tmp_mp4.name,
        )

        if dry_run:
            print("[IG_REELS] Dry run complete — temp MP4 kept at:", tmp_mp4.name, flush=True)
            return

        profile_url = settings.get("ig_profile_url") or "https://www.instagram.com/"
        bridge_domain = (settings.get("bridge_base_url") or BRIDGE_BASE_URL).strip().rstrip("/")
        short_comment_url = create_safe_short_link(candidate["comment_url"], bridge_domain)

        auto_hashtags = settings.get("auto_hashtags_enabled", True)
        hashtag_count = int(settings.get("hashtag_count") or 5)
        seed_keywords = settings.get("hashtag_seed_keywords") or ""
        final_caption, added_tags, tag_source = append_hashtags_to_caption(
            reel_meta["caption"],
            reel_meta["hook_text"],
            platform="instagram",
            count=hashtag_count,
            seed_keywords=seed_keywords,
            enabled=bool(auto_hashtags),
        )
        if added_tags:
            add_log(
                "SCHEDULER",
                "info",
                f"IG Hashtag Engine ({tag_source}): {' '.join(added_tags)}",
            )

        pub_result = await publish_ig_reel_playwright(
            tmp_mp4.name,
            final_caption,
            short_comment_url,
            profile_url,
        )
        reel_url = pub_result.get("reel_url")

        upsert_ig_reel_history(
            {
                "source_key": candidate["source_key"],
                "hook_text": reel_meta["hook_text"],
                "first_comment": short_comment_url,
                "reel_url": reel_url,
                "status": "published",
                "error_message": None,
            }
        )

        add_log(
            "SCHEDULER",
            "success",
            f"IG Reel published: {reel_meta['hook_text']} -> {reel_url or profile_url} (comment_posted={pub_result['comment_posted']})",
        )
    except Exception as exc:
        if not dry_run:
            try:
                upsert_ig_reel_history(
                    {
                        "source_key": candidate["source_key"],
                        "hook_text": "IG Reel (failed)",
                        "first_comment": candidate["comment_url"],
                        "reel_url": None,
                        "status": "failed",
                        "error_message": str(exc),
                    }
                )
            except Exception as db_exc:
                print(f"[IG_REELS] Failed to record error in ig_reels_history: {db_exc}", flush=True)
            add_log("SCHEDULER", "error", f"IG Reel failed: {exc}")
        raise
    finally:
        if target_source_key:
            try:
                sb_fetch(
                    "automation_settings?id=eq.1",
                    "PATCH",
                    {"manual_reel_trigger": "", "manual_reel_source_key": ""},
                )
            except Exception:
                pass
        if candidate["cleanup_image"] and os.path.exists(candidate["local_image_path"]):
            os.remove(candidate["local_image_path"])
        if not dry_run and os.path.exists(tmp_mp4.name):
            os.remove(tmp_mp4.name)


if __name__ == "__main__":
    asyncio.run(main())
