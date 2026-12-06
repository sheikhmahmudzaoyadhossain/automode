"""
SFW Image-to-Reel Generator (1080x1920, ~8s, 30fps MP4)
- Trending MP3 audio from assets/music/ (cleanly looped/trimmed with fade-in/out)
- Multi-Photo Switch: 3 distinct cuts (~2.7s each) with crisp white-flash punch transitions
- Beat-Shake Motion: rhythmic bass-pulse zoom + subtle camera shake via FFmpeg
- Native Bangla + Color Emoji Banner: rendered as transparent PNG via Playwright Chromium
  (fixes broken Bangla ligatures and missing emoji boxes)
"""
import asyncio
import concurrent.futures
import os
import random
import re
import subprocess
import tempfile
from pathlib import Path

import imageio_ffmpeg
from PIL import Image, ImageFilter

BASE_DIR = Path(__file__).resolve().parent.parent
ASSETS_DIR = BASE_DIR / "assets"
FONTS_DIR = ASSETS_DIR / "fonts"
MUSIC_DIR = ASSETS_DIR / "music"
SAFE_PHOTOS_DIR = ASSETS_DIR / "safe_photos"

WIDTH = 1080
HEIGHT = 1920
FPS = 30
SEGMENT_SEC = 2.7
DURATION_SEC = 8

BANNER_TEXT = "ভি'ডি'ও লি:ন কমেন 💥👇"

UNSAFE_KEYWORDS = {
    "nude", "naked", "nsfw", "porn", "xxx", "sex", "fuck", "boobs", "boob", "tits",
    "pussy", "dick", "cock", "nipple", "hentai", "adult", "18+", "strip", "bikini",
    "lingerie", "bra", "panty", "erotic", "explicit", "hardcore", "fingering",
    "bhabi", "kiss", "kissing", "hot", "sexy", "aunty", "milf", "mms", "leaked",
    "scandal", "bedroom", "cleavage", "horny", "thirsty", "intimate", "seductive",
    "uncensored", "booty",
}

CAPTION_HOOKS = [
    "⚡ শেষ পর্যন্ত দেখুন, চমকে যাবেন!",
    "🔥 আজকের নতুন কালেকশন এখনই দেখুন!",
    "✨ ২০২৬-এর সেরা আপডেট — মিস করবেন না!",
    "👀 পুরোটা দেখলে অবাক হবেন — লিংক কমেন্টে!",
    "🎬 নতুন ভাইরাল শর্টস আপডেট চলে এসেছে!",
]

HASHTAG_POOLS = [
    ["#reelsfb", "#viralreels", "#banglareels", "#trending", "#dekhbinaki", "#BangladeshViral"],
    ["#reelsfb", "#BanglaShorts", "#TrendingReels", "#ViralContent", "#dekhbinaki", "#ForyouPage"],
    ["#viralreels", "#BanglaCreator", "#BDCreator", "#LatestTrend", "#dekhbinaki", "#reelsfb"],
]


def is_safe_content(text: str) -> bool:
    """Rejects any title/filename containing explicit or policy-violating keywords."""
    lower = (text or "").lower()
    tokens = set(re.findall(r"[a-z0-9+]+", lower))
    return not any(bad in tokens or bad in lower for bad in UNSAFE_KEYWORDS)


def generate_seo_caption(hook_text: str | None = None) -> str:
    hook = hook_text or random.choice(CAPTION_HOOKS)
    tags = " ".join(random.choice(HASHTAG_POOLS))
    return f"{hook}\n.\n{tags}"


def pick_random_music() -> Path | None:
    """Select a real audio track from assets/music/ (no synthesized fallback)."""
    if not MUSIC_DIR.exists():
        return None
    tracks = [p for p in MUSIC_DIR.iterdir() if p.suffix.lower() in (".mp3", ".m4a", ".wav")]
    return random.choice(tracks) if tracks else None


def _compose_9_16_cut(src_img: Image.Image, crop_mode: int = 0) -> Image.Image:
    """
    Build a crisp 1080x1920 frame from src_img with blurred background.
    crop_mode 0: full framed subject
    crop_mode 1: upper-center punch crop (1.22x)
    crop_mode 2: close-up center punch crop (1.38x)
    """
    src = src_img.convert("RGB")
    if crop_mode == 1:
        cw, ch = int(src.width * 0.82), int(src.height * 0.82)
        left = (src.width - cw) // 2
        top = max(0, int((src.height - ch) * 0.28))
        src = src.crop((left, top, left + cw, top + ch))
    elif crop_mode == 2:
        cw, ch = int(src.width * 0.70), int(src.height * 0.70)
        left = (src.width - cw) // 2
        top = max(0, int((src.height - ch) * 0.22))
        src = src.crop((left, top, left + cw, top + ch))

    # Blurred full-bleed 9:16 background
    bg_ratio = max(WIDTH / src.width, HEIGHT / src.height)
    bg_size = (int(src.width * bg_ratio), int(src.height * bg_ratio))
    bg = src.resize(bg_size, Image.Resampling.LANCZOS)
    b_left = (bg.width - WIDTH) // 2
    b_top = (bg.height - HEIGHT) // 2
    bg = bg.crop((b_left, b_top, b_left + WIDTH, b_top + HEIGHT))
    bg = bg.filter(ImageFilter.GaussianBlur(radius=28))

    dark_overlay = Image.new("RGBA", (WIDTH, HEIGHT), (8, 10, 18, 85))
    canvas = Image.alpha_composite(bg.convert("RGBA"), dark_overlay)

    # Centered sharp foreground subject
    max_w, max_h = 1040, 1460
    fg_ratio = min(max_w / src.width, max_h / src.height)
    fg_size = (int(src.width * fg_ratio), int(src.height * fg_ratio))
    fg = src.resize(fg_size, Image.Resampling.LANCZOS).convert("RGBA")
    fg_x = (WIDTH - fg.width) // 2
    fg_y = (HEIGHT - fg.height) // 2 - 40
    canvas.paste(fg, (fg_x, fg_y), fg)
    return canvas.convert("RGB")


def _render_banner_png_sync(out_png: str, banner_text: str = BANNER_TEXT) -> None:
    """Render transparent 1080x1920 Bangla + color emoji white pill banner via Playwright Chromium."""
    from playwright.sync_api import sync_playwright

    font_path = FONTS_DIR / "HindSiliguri-Bold.ttf"
    if not font_path.exists():
        font_path = FONTS_DIR / "NotoSansBengali.ttf"
    font_uri = font_path.as_uri() if font_path.exists() else ""

    font_face_css = (
        f"@font-face {{ font-family: 'BanglaReel'; src: url('{font_uri}'); font-weight: 700; }}"
        if font_uri
        else ""
    )

    html = f"""<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  {font_face_css}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  html, body {{
    width: {WIDTH}px;
    height: {HEIGHT}px;
    background: transparent;
    overflow: hidden;
  }}
  .stage {{
    position: relative;
    width: {WIDTH}px;
    height: {HEIGHT}px;
    background: transparent;
  }}
  .pill {{
    position: absolute;
    top: 77%;
    left: 50%;
    transform: translate(-50%, -50%);
    background: rgba(255, 255, 255, 0.94);
    border-radius: 14px;
    padding: 14px 28px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.38);
    white-space: nowrap;
    font-family: 'BanglaReel', 'Hind Siliguri', 'Noto Sans Bengali', 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif;
    font-size: 46px;
    font-weight: 800;
    color: #dc2626;
    letter-spacing: 0.2px;
    line-height: 1.25;
  }}
</style>
</head>
<body>
  <div class="stage">
    <div class="pill">{banner_text}</div>
  </div>
</body>
</html>"""

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=1)
        page.set_content(html, wait_until="load")
        page.screenshot(path=out_png, omit_background=True)
        browser.close()


def render_banner_png(out_png: str, banner_text: str = BANNER_TEXT) -> None:
    """Safely render the Playwright PNG whether inside or outside an active asyncio event loop."""
    try:
        asyncio.get_running_loop()
        in_loop = True
    except RuntimeError:
        in_loop = False

    if not in_loop:
        _render_banner_png_sync(out_png, banner_text)
        return

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pool.submit(_render_banner_png_sync, out_png, banner_text).result()


def create_reel(
    image_path: str | Path | None = None,
    output_mp4: str | Path = "output_reel.mp4",
    title_hint: str = "",
    top_hook: str | None = None,
    duration_sec: int = DURATION_SEC,
    extra_images: list[str | Path] | None = None,
    image_paths: list[str | Path] | None = None,
    second_image_path: str | Path | None = None,
) -> dict:
    """
    Generate a dynamic ~8s 1080x1920 30fps MP4 Reel with:
      - 2-Photo Transformation Mode (v1 0-3.5s -> white-flash beat drop -> v2 3.5-8.0s beat-shake)
        OR 3-cut multi-photo/crop switch for single images
      - Playwright-rendered white/red Bangla + color emoji pill banner at 77% height
      - Trending MP3 audio from assets/music/
    """
    resolved_paths: list[Path] = []
    if image_paths:
        resolved_paths = [Path(p) for p in image_paths if p]
    else:
        if image_path:
            resolved_paths.append(Path(image_path))
        if second_image_path:
            resolved_paths.append(Path(second_image_path))
        for p in extra_images or []:
            if p:
                resolved_paths.append(Path(p))

    if not resolved_paths:
        raise ValueError("At least one image path is required.")

    for p in resolved_paths:
        if not is_safe_content(f"{p.name} {title_hint}"):
            raise ValueError(f"Blocked by SFW safety filter: {title_hint or p}")

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    output_mp4 = Path(output_mp4)
    output_mp4.parent.mkdir(parents=True, exist_ok=True)

    cut_frames: list[str] = []
    banner_png = tempfile.NamedTemporaryFile(suffix=".png", delete=False).name

    try:
        render_banner_png(banner_png, BANNER_TEXT)
        music = pick_random_music()

        if len(resolved_paths) == 2:
            # Paired Before -> Transform -> After (8.0s total)
            for p in resolved_paths:
                with Image.open(p) as im:
                    frame = _compose_9_16_cut(im, crop_mode=0)
                tmp_cut = tempfile.NamedTemporaryFile(suffix=".png", delete=False).name
                frame.save(tmp_cut, "PNG")
                cut_frames.append(tmp_cut)

            seg1_dur = 3.64
            seg2_dur = 4.50
            seg1_frames = int(round(seg1_dur * FPS))  # 109 frames
            seg2_frames = int(round(seg2_dur * FPS))  # 135 frames
            total_dur = 8.00  # 3.64 + 4.50 - 0.14 flash xfade at 3.50s

            v1_expr = (
                f"scale=1080:1920,"
                f"zoompan=z='min(1.0+0.0012*on,1.13)+0.012*abs(sin(on*0.24))':d={seg1_frames}:"
                f"x='iw/2-(iw/zoom/2)+2*sin(on*0.5)':"
                f"y='ih/2-(ih/zoom/2)+2*cos(on*0.5)':s={WIDTH}x{HEIGHT}:fps={FPS},"
                f"setpts=PTS-STARTPTS"
            )
            v2_expr = (
                f"scale=1080:1920,"
                f"zoompan=z='1.05+0.055*abs(sin(on*0.28))':d={seg2_frames}:"
                f"x='iw/2-(iw/zoom/2)+8*sin(on*0.8)':"
                f"y='ih/2-(ih/zoom/2)+6*cos(on*1.0)':s={WIDTH}x{HEIGHT}:fps={FPS},"
                f"setpts=PTS-STARTPTS"
            )

            cmd = [
                ffmpeg_exe, "-y",
                "-loop", "1", "-t", str(seg1_dur), "-i", cut_frames[0],
                "-loop", "1", "-t", str(seg2_dur), "-i", cut_frames[1],
                "-loop", "1", "-t", str(total_dur), "-i", banner_png,
            ]
            filter_parts = [
                f"[0:v]{v1_expr}[c0]",
                f"[1:v]{v2_expr}[c1]",
                "[c0][c1]xfade=transition=fadewhite:duration=0.14:offset=3.50[vbase]",
                "[vbase][2:v]overlay=0:0:shortest=1,format=yuv420p[vout]",
            ]
            audio_idx = 3
        else:
            # Single-photo or 3+ photos: 3 dynamic cuts with flash transitions
            for idx in range(3):
                src_p = resolved_paths[idx % len(resolved_paths)]
                crop_mode = idx if len(resolved_paths) == 1 else (idx % 2)
                with Image.open(src_p) as im:
                    frame = _compose_9_16_cut(im, crop_mode=crop_mode)
                tmp_cut = tempfile.NamedTemporaryFile(suffix=".png", delete=False).name
                frame.save(tmp_cut, "PNG")
                cut_frames.append(tmp_cut)

            seg_frames = int(SEGMENT_SEC * FPS)
            total_dur = 7.82

            shake_expr = (
                f"scale=1080:1920,"
                f"zoompan=z='1.04+0.045*abs(sin(on*0.26))':d={seg_frames}:"
                f"x='iw/2-(iw/zoom/2)+7*sin(on*0.75)':"
                f"y='ih/2-(ih/zoom/2)+5*cos(on*0.95)':s={WIDTH}x{HEIGHT}:fps={FPS},"
                f"setpts=PTS-STARTPTS"
            )

            cmd = [
                ffmpeg_exe, "-y",
                "-loop", "1", "-t", str(SEGMENT_SEC), "-i", cut_frames[0],
                "-loop", "1", "-t", str(SEGMENT_SEC), "-i", cut_frames[1],
                "-loop", "1", "-t", str(SEGMENT_SEC), "-i", cut_frames[2],
                "-loop", "1", "-t", str(total_dur), "-i", banner_png,
            ]
            filter_parts = [
                f"[0:v]{shake_expr}[c0]",
                f"[1:v]{shake_expr}[c1]",
                f"[2:v]{shake_expr}[c2]",
                "[c0][c1]xfade=transition=fadewhite:duration=0.14:offset=2.56[v01]",
                "[v01][c2]xfade=transition=fadewhite:duration=0.14:offset=5.12[vbase]",
                "[vbase][3:v]overlay=0:0:shortest=1,format=yuv420p[vout]",
            ]
            audio_idx = 4

        if music:
            cmd += ["-stream_loop", "-1", "-i", str(music)]
            fade_out_st = max(1.0, total_dur - 0.8)
            filter_parts.append(
                f"[{audio_idx}:a]atrim=0:{total_dur:.2f},afade=t=in:st=0:d=0.4,"
                f"afade=t=out:st={fade_out_st:.2f}:d=0.8,volume=0.95[aout]"
            )
            cmd += [
                "-filter_complex", ";".join(filter_parts),
                "-map", "[vout]",
                "-map", "[aout]",
                "-c:a", "aac",
                "-b:a", "128k",
            ]
        else:
            cmd += [
                "-filter_complex", ";".join(filter_parts),
                "-map", "[vout]",
            ]

        cmd += [
            "-t", f"{total_dur:.2f}",
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-crf", "23",
            "-threads", "0",
            "-movflags", "+faststart",
            str(output_mp4),
        ]

        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    finally:
        if os.path.exists(banner_png):
            os.remove(banner_png)
        for p in cut_frames:
            if os.path.exists(p):
                os.remove(p)

    return {
        "output_mp4": str(output_mp4),
        "hook_text": BANNER_TEXT,
        "caption": generate_seo_caption(),
        "duration_sec": round(total_dur, 2),
        "music": music.name if music else None,
        "photo_count": len(resolved_paths),
    }


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 3:
        print("Usage: python reel_maker.py <input_image> <output_mp4>")
        sys.exit(1)
    res = create_reel(sys.argv[1], sys.argv[2])
    print("Reel created:", res)
