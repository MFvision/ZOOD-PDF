#!/usr/bin/env python3
"""Gives the bundled text faces the signs people type that they do not have.

Words put on a page (Add text, Edit text, headers, a signature's lines) are
written in one face. A sign that face lacks was drawn as an empty box: a tick,
and the riyal's own sign, U+20C1, which fonts made before 2025 do not know
(found 2026-12-31). Made PDFs and form fields look in several faces, so the
signs face gets the riyal too.

Every face named here is under the SIL Open Font License with no reserved
name. New glyphs go after the ones a face has, whose numbers and shapes stay
as they were; running this again changes nothing. Needs fontTools (MIT).

    python3 scripts/fonts/add-signs.py
"""
from pathlib import Path

from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[2]
SHIPPED = ROOT / "packages/ui/public/fonts"
# The iPhone app and the tests take theirs from here: the same files.
COPIES = ROOT / "tests/fonts"

RIYAL = "\u20c1"
SIGNS = RIYAL + "﷼✓✔✗✘☐☑☒★☆●○■□▪▫◆◇►◄▶◀→←↑↓↔⇒⇐➢➤✉☎✆➔✦❖✱"
# Where a sign comes from: the first of these that has it.
DONORS = ["NotoNaskhArabic-Variable.ttf", "NotoSansSymbols2-Subset.ttf", "Inter-Variable.ttf"]


def add(name: str, signs: str, copies: bool) -> None:
    path = SHIPPED / name
    font = TTFont(path, recalcBBoxes=False, recalcTimestamp=False)
    has = font.getBestCmap()
    order = list(font.getGlyphOrder())
    added, sources = [], set()
    for sign in signs:
        if ord(sign) in has:
            continue
        for donor_name in DONORS:
            donor = TTFont(SHIPPED / donor_name)
            glyph = donor.getBestCmap().get(ord(sign))
            if glyph and donor_name != name:
                break
        else:
            raise SystemExit(f"no face has {sign} (U+{ord(sign):04X})")
        scale = font["head"].unitsPerEm / donor["head"].unitsPerEm
        shapes = donor.getGlyphSet()
        drawn = DecomposingRecordingPen(shapes)
        shapes[glyph].draw(drawn)
        pen = TTGlyphPen(None)
        drawn.replay(TransformPen(pen, (scale, 0, 0, scale, 0, 0)))
        shape = pen.glyph()
        shape.recalcBounds(None)
        new = f"zood.uni{ord(sign):04X}"
        order.append(new)
        font["glyf"].glyphs[new] = shape
        font["hmtx"].metrics[new] = (round(donor["hmtx"][glyph][0] * scale), shape.xMin)
        if "vmtx" in font:
            font["vmtx"].metrics[new] = (font["head"].unitsPerEm, 0)
        if "gvar" in font:
            font["gvar"].variations[new] = []
        for table in font["cmap"].tables:
            if table.isUnicode():
                table.cmap[ord(sign)] = new
        added.append(new)
        sources.add(donor["name"].getDebugName(0))
    if not added:
        print(f"{name}: has them all")
        return
    if "HVAR" in font:
        # A glyph past the end of the width map would take the last one's change of width.
        table = font["HVAR"].table
        if table.AdvWidthMap is None:
            raise SystemExit(f"{name}: widths by glyph number; give it a map first")
        still = next(
            index
            for index in table.AdvWidthMap.mapping.values()
            if not any(table.VarStore.VarData[index >> 16].Item[index & 0xFFFF])
        )
        for new in added:
            table.AdvWidthMap.mapping[new] = still
    font.setGlyphOrder(order)
    font["glyf"].glyphOrder = order
    font["maxp"].numGlyphs = len(order)
    for record in font["name"].names:
        if record.nameID == 0:
            record.string = f"{record.toUnicode()} Signs added from: {'; '.join(sorted(sources))}"
    font.save(path)
    if copies:
        (COPIES / name).write_bytes(path.read_bytes())
    print(f"{name}: {len(added)} added")


if __name__ == "__main__":
    # The signs face first: the others take theirs from it.
    add("NotoSansSymbols2-Subset.ttf", RIYAL, copies=False)
    for face in ("Amiri-Regular.ttf", "Cairo-Variable.ttf", "Inter-Variable.ttf"):
        add(face, SIGNS, copies=True)
