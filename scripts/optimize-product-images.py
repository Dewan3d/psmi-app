"""
PSMI System — Product Image Optimizer & Supabase Matcher
Resizes & compresses raw images from ../Product Images/ into
psmi-app/public/products/<slug>.webp (max 800x800, WebP q=82).
"""

import os
import re
import sys
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = ROOT / "Product Images"
OUT_DIR = Path(__file__).resolve().parents[1] / "public" / "products"
MAX_DIM = 800
WEBP_QUALITY = 82

EXT_PRIORITY = {".png": 3, ".webp": 2, ".jpg": 1, ".jpeg": 1}


def to_slug(filename: str) -> str:
    stem = Path(filename).stem
    # Strip duplicate suffixes like " (2)"
    stem = re.sub(r"\s*\(\d+\)\s*$", "", stem)
    # Normalize spaces/underscores to hyphens
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", stem).strip("-").lower()
    return slug


def main():
    if not SRC_DIR.exists():
        print(f"ERROR: Source folder not found: {SRC_DIR}")
        sys.exit(1)

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # Deduplicate by slug: prefer transparent PNG, then larger file size
    chosen: dict[str, Path] = {}
    raw_total_bytes = 0

    for f in sorted(SRC_DIR.iterdir()):
        if not f.is_file():
            continue
        ext = f.suffix.lower()
        if ext not in EXT_PRIORITY:
            continue
        raw_total_bytes += f.stat().st_size
        slug = to_slug(f.name)
        if not slug:
            continue

        if slug not in chosen:
            chosen[slug] = f
        else:
            prev = chosen[slug]
            prev_score = (EXT_PRIORITY[prev.suffix.lower()], prev.stat().st_size)
            curr_score = (EXT_PRIORITY[ext], f.stat().st_size)
            if curr_score > prev_score:
                chosen[slug] = f

    out_total_bytes = 0
    print(f"Optimizing {len(chosen)} unique product images from {SRC_DIR} -> {OUT_DIR}\n")

    for slug, src_path in sorted(chosen.items()):
        out_path = OUT_DIR / f"{slug}.webp"
        with Image.open(src_path) as im:
            im = ImageOps.exif_transpose(im)
            # Preserve transparency if present
            if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
                im = im.convert("RGBA")
            else:
                im = im.convert("RGB")

            im.thumbnail((MAX_DIM, MAX_DIM), Image.Resampling.LANCZOS)
            im.save(out_path, format="WEBP", quality=WEBP_QUALITY, method=6)

        src_kb = src_path.stat().st_size / 1024
        out_kb = out_path.stat().st_size / 1024
        out_total_bytes += out_path.stat().st_size
        print(f"  {slug:20s} <- {src_path.name:24s} ({src_kb:7.1f} KB -> {out_kb:5.1f} KB)")

    print(
        f"\nDone! {len(chosen)} WebP images created: "
        f"{raw_total_bytes / (1024*1024):.2f} MB raw -> {out_total_bytes / (1024*1024):.2f} MB optimized "
        f"({(1 - out_total_bytes / max(raw_total_bytes, 1)) * 100:.1f}% reduction)"
    )


if __name__ == "__main__":
    main()
