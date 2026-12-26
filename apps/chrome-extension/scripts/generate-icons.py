#!/usr/bin/env python3
"""Generate crisp Skydive Liquid Glass extension PNG icons at exact 16, 48, 128 px."""
from pathlib import Path
import math
from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parent.parent / "icons"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def render_icon(size: int) -> Image.Image:
    # Supersample 4x for crisp antialiasing even at 16x16
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded squircle backdrop with subtle sky gradient
    margin = int(s * 0.04)
    radius = int(s * 0.24)
    bg = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    bg_px = bg.load()
    for y in range(s):
        t = y / max(1, s - 1)
        r = int(88 * (1 - t) + 38 * t)
        g = int(217 * (1 - t) + 92 * t)
        b = int(251 * (1 - t) + 255 * t)
        for x in range(s):
            bg_px[x, y] = (r, g, b, 255)

    mask = Image.new("L", (s, s), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle([margin, margin, s - margin, s - margin], radius=radius, fill=255)
    img.paste(bg, (0, 0), mask)

    # Specular glass rim highlight
    rim_w = max(2, int(s * 0.035))
    draw.rounded_rectangle(
        [margin + rim_w // 2, margin + rim_w // 2, s - margin - rim_w // 2, s - margin - rim_w // 2],
        radius=max(2, radius - rim_w // 2),
        outline=(235, 254, 255, 210),
        width=rim_w,
    )

    # 6-lobed Skydive cloud silhouette in luminous frosted white
    cx, cy = s * 0.5, s * 0.5
    ring_r = s * 0.175
    lobe_r = s * 0.145
    cloud_color = (245, 251, 255, 245)
    draw.ellipse([cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r], fill=cloud_color)
    for i in range(6):
        angle = math.radians(i * 60 - 90)
        lx = cx + math.cos(angle) * ring_r
        ly = cy + math.sin(angle) * ring_r
        draw.ellipse([lx - lobe_r, ly - lobe_r, lx + lobe_r, ly + lobe_r], fill=cloud_color)

    # Rounded pointer cutout inside cloud (deep cobalt #002F6D)
    ptr = [
        (cx - s * 0.085, cy - s * 0.11),
        (cx + s * 0.135, cy - s * 0.02),
        (cx + s * 0.035, cy + s * 0.045),
        (cx - s * 0.015, cy + s * 0.14),
    ]
    draw.polygon(ptr, fill=(0, 47, 109, 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


for px in (16, 48, 128):
    icon = render_icon(px)
    dest = OUT_DIR / f"icon-{px}.png"
    icon.save(dest, "PNG")
    print(f"Generated {dest} ({icon.size[0]}x{icon.size[1]})")
