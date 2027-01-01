#!/usr/bin/env python3
"""Writes down which characters the bundled text faces have.

Words put on a page are written in one face, and the person may choose one
that has none of their letters: Inter has no Arabic, Amiri and Cairo no Greek
or Cyrillic. The interface has to know that while the words are being typed,
before any font is loaded (`packages/ui/src/edit/fontMatch.ts`), so the lists
are kept beside it. Run again after a face changes; `faceCoverage.test.ts`
fails until then. Needs fontTools (MIT).

    python3 scripts/fonts/coverage.py
"""
from pathlib import Path

from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[2]
FONTS = ROOT / "packages/ui/public/fonts"
OUT = ROOT / "packages/ui/src/edit/faceCoverage.ts"
FACES = {"amiri": "Amiri-Regular.ttf", "cairo": "Cairo-Variable.ttf", "inter": "Inter-Variable.ttf"}


def runs(codes: list[int]) -> str:
    found: list[list[int]] = []
    for code in codes:
        if found and found[-1][1] == code - 1:
            found[-1][1] = code
        else:
            found.append([code, code])
    return ",".join(f"{a:x}" if a == b else f"{a:x}-{b:x}" for a, b in found)


lines = [
    "/**",
    " * The characters each bundled face has, as runs of code points in hex.",
    " * Written by `scripts/fonts/coverage.py`; not by hand.",
    " */",
    "export const FACE_COVERAGE = {",
]
for face, name in FACES.items():
    lines.append(f"  {face}:")
    lines.append(f"    '{runs(sorted(TTFont(FONTS / name).getBestCmap()))}',")
lines += ["} as const;", ""]
OUT.write_text("\n".join(lines), encoding="utf-8")
