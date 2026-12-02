#!/usr/bin/env python3
"""Generate the Onigiri app icon, favicons and macOS .icns from the mascot.

Requirements: Python 3 and Pillow.
Run from the project root:

    python3 build/make-icons.py

The sidebar uses the separate, transparent `public/mascot.png`. This script
builds the square app/favicon versions from `assets/mascot-source.jpg`.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets" / "mascot-source.jpg"

# Compose at 2x and downsample for clean edges.
S = 2048


def remove_gray_background(source: Image.Image) -> Image.Image:
    """Flood-fill the low-saturation JPEG background and return RGBA."""
    rgb = source.convert("RGB")
    arr = np.asarray(rgb).astype(int)
    saturation = arr.max(axis=2) - arr.min(axis=2)
    candidate = saturation <= 30

    # Pillow's L-mode flood fill can silently no-op on large images; use RGB.
    mask = Image.fromarray((candidate.astype("uint8") * 255)).convert("RGB")
    width, height = mask.size
    seeds = [(0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1)]
    for x in range(0, width, 10):
        seeds += [(x, 0), (x, height - 1)]
    for y in range(0, height, 10):
        seeds += [(0, y), (width - 1, y)]
    for seed in seeds:
        if mask.getpixel(seed) == (255, 255, 255):
            ImageDraw.floodfill(mask, seed, (128, 128, 128))

    background = np.asarray(mask)[:, :, 0] == 128
    alpha = Image.fromarray(np.where(background, 0, 255).astype("uint8"))
    alpha = alpha.filter(ImageFilter.GaussianBlur(0.8))
    rgba = rgb.convert("RGBA")
    rgba.putalpha(alpha)
    return rgba


def squared_mascot() -> Image.Image:
    """Return a 1024px square, transparent mascot with a small safe margin."""
    mascot = remove_gray_background(Image.open(SOURCE))
    mascot = mascot.crop(mascot.getchannel("A").getbbox())
    width, height = mascot.size
    side = max(width, height)
    pad = int(side * 0.04)
    canvas = Image.new("RGBA", (side + 2 * pad, side + 2 * pad), (0, 0, 0, 0))
    canvas.alpha_composite(mascot, ((side - width) // 2 + pad, (side - height) // 2 + pad))
    return canvas.resize((1024, 1024), Image.Resampling.LANCZOS)


def lerp(color_a: tuple[int, int, int], color_b: tuple[int, int, int], t: np.ndarray) -> np.ndarray:
    t = np.clip(t, 0, 1)[..., None]
    return np.array(color_a, dtype=np.float32) * (1 - t) + np.array(color_b, dtype=np.float32) * t


def build_icon() -> Image.Image:
    cx = cy = S // 2
    x0, y0, x1, y1 = 144, 144, S - 144, S - 144
    corner_radius = 380
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    xn, yn = xx / (S - 1), yy / (S - 1)

    # Glossy violet squircle.
    gradient = lerp((168, 108, 255), (86, 34, 214), np.clip(0.30 * xn + 0.70 * yn, 0, 1))
    highlight = np.exp(-(((xn - 0.30) / 0.30) ** 2 + ((yn - 0.16) / 0.26) ** 2)) * 0.20
    gradient = gradient * (1 - highlight[..., None]) + np.array([255, 255, 255], dtype=np.float32) * highlight[..., None]
    vignette = np.clip((yn - 0.55) / 0.45, 0, 1)[..., None] * 0.18
    gradient = gradient * (1 - vignette) + np.array([35, 8, 90], dtype=np.float32) * vignette
    background = Image.fromarray(np.clip(gradient, 0, 255).astype("uint8")).convert("RGBA")

    squircle_mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(squircle_mask).rounded_rectangle(
        [x0, y0, x1, y1], radius=corner_radius, fill=255
    )
    icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    icon.paste(background, (0, 0), squircle_mask)

    # Subtle dark edge.
    edge = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle(
        [x0, y0, x1, y1], radius=corner_radius, outline=(30, 8, 60, 110), width=4
    )
    icon.alpha_composite(edge)

    ring_outer, ring_inner = 640, 470

    # Soft shadow behind the white ring.
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse(
        [cx - ring_outer - 2, cy - ring_outer + 14, cx + ring_outer + 2, cy + ring_outer + 14],
        fill=(22, 4, 55, 70),
    )
    icon.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(26)))

    # White ring with a soft radial tint.
    radius = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    ring_t = np.clip((radius - ring_inner) / (ring_outer - ring_inner), 0, 1)[..., None]
    ring_col = np.array([246, 243, 255], dtype=np.float32) * (1 - ring_t) + np.array(
        [255, 255, 255], dtype=np.float32
    ) * ring_t
    ring_col *= 1 - np.clip((yn - 0.55) / 0.45, 0, 1)[..., None] * 0.06
    ring_image = Image.fromarray(np.clip(ring_col, 0, 255).astype("uint8")).convert("RGBA")
    ring_mask = Image.new("L", (S, S), 0)
    ring_draw = ImageDraw.Draw(ring_mask)
    ring_draw.ellipse([cx - ring_outer, cy - ring_outer, cx + ring_outer, cy + ring_outer], fill=255)
    ring_draw.ellipse([cx - ring_inner, cy - ring_inner, cx + ring_inner, cy + ring_inner], fill=0)
    ring = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ring.paste(ring_image, (0, 0), ring_mask)
    icon.alpha_composite(ring)

    # Inner violet field.
    inner_t = np.clip(0.38 * (xn - 0.2) + 0.62 * (yn - 0.2), 0, 1)
    inner = lerp((160, 96, 255), (86, 35, 220), inner_t)
    inner_highlight = np.exp(-(((xn - 0.38) / 0.34) ** 2 + ((yn - 0.28) / 0.30) ** 2)) * 0.16
    inner = inner * (1 - inner_highlight[..., None]) + np.array(
        [255, 255, 255], dtype=np.float32
    ) * inner_highlight[..., None]
    inner_image = Image.fromarray(np.clip(inner, 0, 255).astype("uint8")).convert("RGBA")
    inner_mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(inner_mask).ellipse(
        [cx - ring_inner, cy - ring_inner, cx + ring_inner, cy + ring_inner], fill=255
    )
    inner_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    inner_layer.paste(inner_image, (0, 0), inner_mask)
    icon.alpha_composite(inner_layer)

    # Inner bevel highlight.
    bevel = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(bevel).ellipse(
        [cx - ring_inner, cy - ring_inner, cx + ring_inner, cy + ring_inner],
        outline=(255, 255, 255, 110),
        width=3,
    )
    icon.alpha_composite(bevel)

    # Mascot, scaled to leave a little breathing room inside the ring.
    mascot = squared_mascot()
    mascot = mascot.crop(mascot.getchannel("A").getbbox())
    target_height = 760
    target_width = int(mascot.width * target_height / mascot.height)
    mascot = mascot.resize((target_width, target_height), Image.Resampling.LANCZOS)
    mx = cx - target_width // 2
    my = cy - target_height // 2 + 22

    mascot_shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(mascot_shadow).ellipse(
        [cx - 250, my + target_height - 50, cx + 250, my + target_height + 35],
        fill=(28, 8, 62, 70),
    )
    icon.alpha_composite(mascot_shadow.filter(ImageFilter.GaussianBlur(28)))
    icon.alpha_composite(mascot, (mx, my))

    return icon.resize((1024, 1024), Image.Resampling.LANCZOS)


def main() -> None:
    icon = build_icon()
    icon.save(ROOT / "assets" / "app-icon.png")

    sizes = {
        "public/logo.png": 512,
        "public/apple-touch-icon.png": 180,
        "public/favicon-64.png": 64,
        "public/favicon-32.png": 32,
    }
    for relative, size in sizes.items():
        icon.resize((size, size), Image.Resampling.LANCZOS).save(ROOT / relative)

    iconset = ROOT / "build" / "icon.iconset"
    if iconset.exists():
        shutil.rmtree(iconset)
    iconset.mkdir(parents=True)
    for size in (16, 32, 128, 256, 512):
        icon.resize((size, size), Image.Resampling.LANCZOS).save(
            iconset / f"icon_{size}x{size}.png"
        )
        icon.resize((size * 2, size * 2), Image.Resampling.LANCZOS).save(
            iconset / f"icon_{size}x{size}@2x.png"
        )
    subprocess.run(
        ["iconutil", "-c", "icns", str(iconset), "-o", str(ROOT / "assets" / "icon.icns")],
        check=True,
    )
    shutil.rmtree(iconset)
    print("Generated assets/app-icon.png, assets/icon.icns and public favicons.")


if __name__ == "__main__":
    main()
