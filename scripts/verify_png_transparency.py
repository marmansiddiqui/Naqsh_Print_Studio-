"""Inspect an exported PNG to verify transparency, dimensions, and PPI metadata.

Usage (from project root in Git Bash, with backend/.venv installed):
    backend/.venv/Scripts/python.exe scripts/verify_png_transparency.py path/to/naqsh-print-xxxx.png
"""

from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image


def inspect_png(png_path: Path) -> int:
    if not png_path.is_file():
        print(f"ERROR: File not found: {png_path}")
        return 1

    with Image.open(png_path) as img:
        print(f"File:        {png_path}")
        print(f"Format:      {img.format}")
        print(f"Mode:        {img.mode}")
        print(f"Dimensions:  {img.width} x {img.height} px")

        dpi = img.info.get("dpi")
        if dpi:
            print(f"PPI / DPI:   {float(dpi[0]):.2f} x {float(dpi[1]):.2f}")
        else:
            print("PPI / DPI:   (missing)")

        if img.mode != "RGBA":
            print("WARNING: Image is NOT RGBA — it has no alpha transparency channel.")
            return 1

        alpha = img.getchannel("A")
        hist = alpha.histogram()
        total = img.width * img.height
        transparent_px = hist[0]
        opaque_px = hist[255]
        partial_px = total - transparent_px - opaque_px

        corners = {
            "top-left": img.getpixel((0, 0)),
            "top-right": img.getpixel((img.width - 1, 0)),
            "bottom-left": img.getpixel((0, img.height - 1)),
            "bottom-right": img.getpixel((img.width - 1, img.height - 1)),
        }

        print(f"Transparent: {transparent_px:,} px ({transparent_px / total * 100:.2f}%)")
        print(f"Semi-alpha:  {partial_px:,} px ({partial_px / total * 100:.2f}%)")
        print(f"Opaque:      {opaque_px:,} px ({opaque_px / total * 100:.2f}%)")
        print("Corners (R,G,B,A):")
        for name, rgba in corners.items():
            print(f"  {name:12s} {rgba}")

        has_transparency = transparent_px > 0
        has_artwork = (opaque_px + partial_px) > 0
        if has_transparency and has_artwork:
            print("PASS: Real RGBA transparency and visible artwork confirmed.")
            return 0
        print("FAIL: PNG is either completely opaque or completely empty.")
        return 1


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: python scripts/verify_png_transparency.py <path-to-exported.png>")
        raise SystemExit(2)
    raise SystemExit(inspect_png(Path(sys.argv[1])))
