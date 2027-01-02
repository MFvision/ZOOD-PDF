#!/usr/bin/env python3
"""Makes the two small faces the engine carries for form answers and comments
that hold no picture of their own (`appearance/bare.rs`): Cairo for Arabic and
Inter for the rest, from the faces the app ships, cut to the letters needed.

    python3 scripts/fonts/field-faces.py        (fontTools 4.69)
"""
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[2]
FROM = ROOT / "packages/ui/public/fonts"
TO = ROOT / "packages/core/warraq-pdf/assets/fonts"

MARKS = [0x20, 0x28, 0x29, 0x2D, 0x2E, 0x2F, 0x3A]
ARABIC = [*MARKS, *range(0x0600, 0x0700), *range(0x200C, 0x2010), *range(0xFB50, 0xFE00), *range(0xFE70, 0xFF00)]
LATIN = [*range(0x20, 0x7F), *range(0xA0, 0x180), *range(0x0386, 0x03CF), *range(0x0400, 0x0460),
         0x2013, 0x2014, 0x2018, 0x2019, 0x201A, 0x201C, 0x201D, 0x201E, 0x2020, 0x2022, 0x2026, 0x2030,
         0x20AC, 0x20C1, 0x2122, 0x2190, 0x2192, 0x2713, 0x2714]


def cut(source: str, letters: list[int], name: str) -> None:
    font = TTFont(FROM / source, recalcTimestamp=False)
    font = instantiateVariableFont(font, {axis.axisTag: axis.defaultValue for axis in font["fvar"].axes})
    options = subset.Options()
    options.layout_features = ["ccmp", "locl", "isol", "init", "medi", "fina", "rlig", "liga", "calt", "mark", "mkmk", "kern"]
    options.hinting = False
    options.notdef_outline = True
    cutter = subset.Subsetter(options)
    cutter.populate(unicodes=letters)
    cutter.subset(font)
    font.save(TO / name)
    print(name, (TO / name).stat().st_size)


TO.mkdir(parents=True, exist_ok=True)
cut("Cairo-Variable.ttf", ARABIC, "FieldArabic.ttf")
cut("Inter-Variable.ttf", LATIN, "FieldLatin.ttf")
