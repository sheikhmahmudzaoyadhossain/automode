"""
SFW Image-to-Reel Generator (1080x1920, 9s, 30fps MP4)
Matches high-retention Facebook Reels style:
  - Blurred full-bleed 9:16 background + centered sharp subject
  - Smooth Ken Burns zoom-in motion (FFmpeg zoompan)
  - Subtle top/bottom dark vignette gradients
  - Bangla + English text overlays with thick black stroke outlines (no boxy pills)
  - Random royalty-free ambient BGM from assets/bgm/ with fade-in/out
  - Built-in SFW keyword safety guard
"""
import os
import random
import re
import subprocess
import tempfile
import textwrap
from pathlib import Path

import imageio_ffmpeg
from PIL import Image, ImageDraw, ImageFilter, ImageFont

BASE_DIR = Path(__file__).resolve().parent.parent
ASSETS_DIR = BASE_DIR / "assets"
FONTS_DIR = ASSETS_DIR / "fonts"
BGM_DIR = ASSETS_DIR / "bgm"
SAFE_PHOTOS_DIR = ASSETS_DIR / "safe_photos"

WIDTH = 1080
HEIGHT = 1920
FPS = 30
DURATION_SEC = 9

UNSAFE_KEYWORDS = {
    "nude", "naked", "nsfw", "porn", "xxx", "sex", "fuck", "boobs", "boob", "tits",
    "pussy", "dick", "cock", "nipple", "hentai", "adult", "18+", "strip", "bikini",
    "lingerie", "bra", "panty", "erotic", "explicit", "hardcore", "fingering",
    "bhabi", "kiss", "kissing", "hot", "sexy", "aunty", "milf", "mms", "leaked",
    "scandal", "bedroom", "cleavage", "horny", "thirsty", "intimate", "seductive",
    "uncensored", "booty",
}

TOP_HOOKS = [
    "নতুন কালেকশন ২০২৬ ✨",
    "আজকের সবচেয়ে ভাইরাল ক্লিপ 🔥",
    "এই ভিডিওটি মিস করবেন না 👀",
    "ফুল ভিডিও পিন কমেন্টে 👇",
    "২০২৩ বনাম ২০২৬ 🔥",
    "দেখলেই চমকে যাবেন 👀",
    "আজকের ট্রেন্ডিং আপডেট ⚡",
    "TOP TRENDING 2026 ✨",
]

BOTTOM_CTAS = [
    ("নতুন কালেকশন", "বিস্তারিত প্রথম কমেন্টে 👇"),
    ("সম্পূর্ণ ভিডিও", "লিংক প্রথম কমেন্টে 👇"),
    ("NEW COLLECTION", "Full Link in Comment 👇"),
    ("ভাইরাল আপডেট", "ভিডিও পিন কমেন্টে 👇"),
]

CAPTION_HOOKS = [
    "⚡ শেষ পর্যন্ত দেখুন, চমকে যাবেন!",
    "🔥 আজকের নতুন ট্রেন্ডিং কালেকশন এখনই দেখুন!",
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


def get_font(size: int) -> ImageFont.FreeTypeFont:
    for fname in ("HindSiliguri-Bold.ttf", "NotoSansBengali.ttf"):
        fpath = FONTS_DIR / fname
        if fpath.exists():
            return ImageFont.truetype(str(fpath), size)
    return ImageFont.load_default()


def generate_seo_caption(hook_text: str | None = None) -> str:
    hook = hook_text or random.choice(CAPTION_HOOKS)
    tags = " ".join(random.choice(HASHTAG_POOLS))
    return f"{hook}\n.\n{tags}"


def _draw_stroked_text(
    draw: ImageDraw.ImageDraw,
    xy: tuple[int, int],
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int],
    stroke_width: int = 7,
) -> None:
    x, y = xy
    # Subtle drop shadow
    draw.text(
        (x + 4, y + 5),
        text,
        font=font,
        fill=(0, 0, 0, 210),
        anchor="mm",
    )
    draw.text(
        (x, y),
        text,
        font=font,
        fill=fill,
        anchor="mm",
        stroke_width=stroke_width,
        stroke_fill=(0, 0, 0),
    )


def build_base_frame(
    image_path: str | Path,
    top_hook: str | None = None,
    cta_pair: tuple[str, str] | None = None,
) -> tuple[Image.Image, str]:
    """Compose a crisp 1080x1920 SFW frame with blurred background + dark vignettes."""
    src = Image.open(image_path).convert("RGB")

    # 1. Blurred full-bleed 9:16 background
    bg_ratio = max(WIDTH / src.width, HEIGHT / src.height)
    bg_size = (int(src.width * bg_ratio), int(src.height * bg_ratio))
    bg = src.resize(bg_size, Image.Resampling.LANCZOS)
    left = (bg.width - WIDTH) // 2
    top = (bg.height - HEIGHT) // 2
    bg = bg.crop((left, top, left + WIDTH, top + HEIGHT))
    bg = bg.filter(ImageFilter.GaussianBlur(radius=28))

    # Darken background slightly so foreground pops
    dark_overlay = Image.new("RGBA", (WIDTH, HEIGHT), (8, 10, 18, 95))
    canvas = bg.convert("RGBA")
    canvas = Image.alpha_composite(canvas, dark_overlay)

    # 2. Centered sharp foreground subject (fit inside 1000x1260)
    max_w, max_h = 1000, 1260
    fg_ratio = min(max_w / src.width, max_h / src.height)
    fg_size = (int(src.width * fg_ratio), int(src.height * fg_ratio))
    fg = src.resize(fg_size, Image.Resampling.LANCZOS).convert("RGBA")
    fg_x = (WIDTH - fg.width) // 2
    fg_y = (HEIGHT - fg.height) // 2 - 20
    canvas.paste(fg, (fg_x, fg_y), fg)

    # 3. Top & bottom dark gradient vignettes for text contrast
    grad = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(grad)
    for i in range(360):
        alpha = int(190 * (1 - i / 360))
        gdraw.line([(0, i), (WIDTH, i)], fill=(0, 0, 0, alpha))
    for i in range(440):
        y = HEIGHT - 1 - i
        alpha = int(215 * (1 - i / 440))
        gdraw.line([(0, y), (WIDTH, y)], fill=(0, 0, 0, alpha))
    canvas = Image.alpha_composite(canvas, grad)

    return canvas.convert("RGB"), top_hook or random.choice(TOP_HOOKS)


def add_text_overlay(
    frame_img: Image.Image,
    top_hook: str,
    cta_pair: tuple[str, str] | None = None,
) -> Image.Image:
    """Render top hook + bottom 2-line CTA onto the 1080x1920 video frame."""
    img = frame_img.copy()
    draw = ImageDraw.Draw(img)

    top_font = get_font(68)
    cta_line1_font = get_font(64)
    cta_line2_font = get_font(56)

    wrapped_top = textwrap.wrap(top_hook, width=22)[:2]
    y_pos = 210
    for line in wrapped_top:
        _draw_stroked_text(draw, (WIDTH // 2, y_pos), line, top_font, (56, 239, 255), stroke_width=8)
        y_pos += 84

    line1, line2 = cta_pair or random.choice(BOTTOM_CTAS)
    _draw_stroked_text(draw, (WIDTH // 2, HEIGHT - 300), line1, cta_line1_font, (255, 224, 51), stroke_width=8)
    _draw_stroked_text(draw, (WIDTH // 2, HEIGHT - 210), line2, cta_line2_font, (255, 92, 71), stroke_width=7)

    return img


def pick_random_bgm() -> Path | None:
    if not BGM_DIR.exists():
        return None
    tracks = [p for p in BGM_DIR.iterdir() if p.suffix.lower() in (".mp3", ".wav", ".m4a")]
    return random.choice(tracks) if tracks else None


def create_reel(
    image_path: str | Path,
    output_mp4: str | Path,
    title_hint: str = "",
    top_hook: str | None = None,
    duration_sec: int = DURATION_SEC,
) -> dict:
    """
    Generate a 1080x1920, 30fps MP4 Reel with Ken Burns zoom-in + BGM.
    Returns metadata dict: {output_mp4, hook_text, caption}.
    """
    if not is_safe_content(f"{Path(image_path).name} {title_hint}"):
        raise ValueError(f"Blocked by SFW safety filter: {title_hint or image_path}")

    # Enforce curated SFW hook pool: never render arbitrary/raw website titles on screen
    safe_hook = top_hook if (top_hook and top_hook in TOP_HOOKS) else random.choice(TOP_HOOKS)

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    base_img, chosen_hook = build_base_frame(image_path, top_hook=safe_hook)
    final_img = add_text_overlay(base_img, chosen_hook)

    output_mp4 = Path(output_mp4)
    output_mp4.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        tmp_png = tmp.name
        final_img.save(tmp_png, "PNG")

    try:
        total_frames = duration_sec * FPS
        bgm = pick_random_bgm()
        zoom_filter = (
            f"scale=1080:1920,"
            f"zoompan=z='min(zoom+0.0008,1.12)':d={total_frames}:"
            f"x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={WIDTH}x{HEIGHT}:fps={FPS},"
            f"format=yuv420p"
        )

        cmd = [ffmpeg_exe, "-y", "-loop", "1", "-i", tmp_png]
        if bgm:
            cmd += ["-i", str(bgm)]
            fade_out_start = max(1.0, duration_sec - 1.0)
            cmd += [
                "-filter_complex",
                f"[0:v]{zoom_filter}[v];"
                f"[1:a]atrim=0:{duration_sec},afade=t=in:st=0:d=0.6,"
                f"afade=t=out:st={fade_out_start}:d=1.0,volume=0.85[a]",
                "-map", "[v]",
                "-map", "[a]",
                "-c:a", "aac",
                "-b:a", "128k",
            ]
        else:
            cmd += ["-vf", zoom_filter]

        cmd += [
            "-t", str(duration_sec),
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", "22",
            "-movflags", "+faststart",
            str(output_mp4),
        ]

        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    finally:
        if os.path.exists(tmp_png):
            os.remove(tmp_png)

    return {
        "output_mp4": str(output_mp4),
        "hook_text": chosen_hook,
        "caption": generate_seo_caption(),
        "duration_sec": duration_sec,
    }


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 3:
        print("Usage: python reel_maker.py <input_image> <output_mp4> [top_hook]")
        sys.exit(1)
    in_img = sys.argv[1]
    out_mp4 = sys.argv[2]
    hook = sys.argv[3] if len(sys.argv) > 3 else None
    res = create_reel(in_img, out_mp4, top_hook=hook)
    print("Reel created:", res)
