#!/usr/bin/env python3
"""Trim a white studio background from a single Lumen Lane menu product image."""
from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()

    with Image.open(args.source) as image:
        rgba = image.convert("RGBA")
    width, height = rgba.size
    red, _, blue = rgba.convert("RGB").split()
    # The generated background is neutral white with mild gray shading while
    # the board and pastry are distinctly warm. Remove neutral pixels only
    # when connected to the image edge, preserving neutral pastry highlights.
    warmth = ImageChops.subtract(red, blue)
    candidate = warmth.point(lambda value: 255 if value <= 12 else 0)
    background_mask = candidate.copy()
    flood = ImageDraw.floodfill
    border_seeds = [(x, 0) for x in range(width)] + [(x, height - 1) for x in range(width)]
    border_seeds += [(0, y) for y in range(height)] + [(width - 1, y) for y in range(height)]
    for seed in border_seeds:
        if background_mask.getpixel(seed) == 255:
            flood(background_mask, seed, 0, thresh=0)
    background = ImageChops.subtract(candidate, background_mask)
    alpha = ImageChops.subtract(rgba.getchannel("A"), background)
    # Feather only the cut edge slightly to avoid a bright fringe on the
    # bakery card background; the internal board and pastry stay untouched.
    alpha = alpha.filter(ImageFilter.GaussianBlur(0.45))
    rgba.putalpha(alpha)
    bbox = alpha.point(lambda value: 255 if value > 8 else 0).getbbox()
    if bbox is None:
        raise ValueError("No foreground board or pastry remained after background removal.")
    pad = 8
    x0, y0, x1, y1 = bbox
    x0, y0 = max(0, x0 - pad), max(0, y0 - pad)
    x1, y1 = min(width, x1 + pad), min(height, y1 + pad)
    cutout = rgba.crop((x0, y0, x1, y1))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    cutout.save(args.output, "WEBP", quality=90, method=6)
    print(f"Saved {args.output}: {cutout.width}x{cutout.height}, fully transparent pixels {alpha.histogram()[0]}")


if __name__ == "__main__":
    main()
