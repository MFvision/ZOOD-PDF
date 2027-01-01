#!/usr/bin/env python3
"""two-part-letters.pdf: Arabic whose hamza and madda are characters of their own.

Some programs write ؤ as و and then the hamza (U+0654), two glyphs with a
text of their own each. The page looks the same as with the letter in one,
which the last lines have for comparison.

    pip install fonttools uharfbuzz
    python3 tests/fixtures/search/make_two_part_letters.py
"""
import io
import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools import subset
from fontTools.ttLib import TTFont

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "tests/corpus/arabic/generators"))
from pdfwriter import PdfWriter  # noqa: E402

HAMZA, BELOW, MADDA = "\u0654", "\u0655", "\u0653"
LINES = [
    f"شو{HAMZA}ون الموظفين",
    f"ري{HAMZA}يس القسم",
    # on the yaa without dots, which no canonical form joins
    f"شاطى{HAMZA} البحر",
    # on the Persian yaa, which Word and Chrome store for Arabic fonts
    f"مبادی{HAMZA} العمل",
    f"ا{HAMZA}حمد ا{BELOW}دارة ا{MADDA}خر",
    f"المسو{HAMZA}ول الاول",
    "شؤون ورئيس وشاطئ في حرف واحد",
    "سوال بلا همزة",
]
SIZE = 24.0
RIGHT = 540.0

data = (ROOT / "tests/fonts/Amiri-Regular.ttf").read_bytes()
face = hb.Face(data)
shaper = hb.Font(face)
upem = face.upem
tt = TTFont(io.BytesIO(data))
widths = [tt["hmtx"][name][0] * 1000 / upem for name in tt.getGlyphOrder()]

ops, texts = [], {}
for row, line in enumerate(LINES):
    # U+034F keeps the shaper from joining the two into one glyph.
    typed = "".join(("\u034f" + c) if c in (HAMZA, BELOW, MADDA) else c for c in line)
    buf = hb.Buffer()
    buf.add_str(typed)
    buf.guess_segment_properties()
    buf.cluster_level = hb.BufferClusterLevel.MONOTONE_CHARACTERS
    hb.shape(shaper, buf, {"dlig": False})
    glyphs = list(zip(buf.glyph_infos, buf.glyph_positions))
    starts = sorted({i.cluster for i, _ in glyphs}) + [len(typed)]
    ends = dict(zip(starts, starts[1:]))
    x = RIGHT - sum(p.x_advance for _, p in glyphs) * SIZE / upem
    y = 760 - row * 60
    for info, pos in glyphs:
        text = typed[info.cluster : ends[info.cluster]].replace("\u034f", "")
        if text:
            # A code for each glyph and text: the same shape can stand for two.
            code = texts.setdefault((info.codepoint, text), len(texts) + 1)
            gx = x + pos.x_offset * SIZE / upem
            gy = y + pos.y_offset * SIZE / upem
            ops.append(f"1 0 0 1 {gx:.2f} {gy:.2f} Tm <{code:04X}> Tj")
        x += pos.x_advance * SIZE / upem

options = subset.Options()
options.retain_gids = True
options.drop_tables += ["GSUB", "GPOS", "GDEF"]
small = subset.Subsetter(options)
small.populate(gids=sorted({gid for gid, _ in texts}))
font = TTFont(io.BytesIO(data), recalcTimestamp=False)
small.subset(font)
buffer = io.BytesIO()
font.save(buffer)

w = PdfWriter()
file = w.add(w.stream(b"/Length1 %d" % len(buffer.getvalue()), buffer.getvalue()))
descriptor = w.add(
    b"<< /Type /FontDescriptor /FontName /AAAAAA+Amiri /Flags 4 /FontBBox [-500 -700 1500 1300]"
    b" /ItalicAngle 0 /Ascent 1069 /Descent -634 /CapHeight 700 /StemV 80 /FontFile2 %d 0 R >>" % file
)
cid_to_gid = bytearray(2 * (len(texts) + 1))
for (gid, _), code in texts.items():
    cid_to_gid[2 * code : 2 * code + 2] = gid.to_bytes(2, "big")
gids = w.add(w.stream(b"", bytes(cid_to_gid)))
each = " ".join(f"{widths[gid]:.0f}" for gid, _ in texts)
cid = w.add(
    b"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+Amiri"
    b" /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >>"
    b" /FontDescriptor %d 0 R /CIDToGIDMap %d 0 R /DW 0 /W [1 [%s]] >>" % (descriptor, gids, each.encode())
)
rows = "\n".join(f"<{code:04X}> <{text.encode('utf-16-be').hex().upper()}>" for (_, text), code in texts.items())
cmap = w.add(
    w.stream(
        b"",
        (
            "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n"
            "/CMapName /X def /CMapType 2 def\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n"
            f"{len(texts)} beginbfchar\n{rows}\nendbfchar\nendcmap end end"
        ).encode(),
    )
)
name = w.add(
    b"<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Amiri /Encoding /Identity-H"
    b" /DescendantFonts [%d 0 R] /ToUnicode %d 0 R >>" % (cid, cmap)
)
content = w.add(w.stream(b"", f"BT /F1 {SIZE:.0f} Tf\n{chr(10).join(ops)}\nET".encode()))
pages = w.reserve()
page = w.add(
    b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595 842] /Contents %d 0 R"
    b" /Resources << /Font << /F1 %d 0 R >> >> >>" % (pages, content, name)
)
w.set(pages, b"<< /Type /Pages /Count 1 /Kids [%d 0 R] >>" % page)
root = w.add(b"<< /Type /Catalog /Pages %d 0 R >>" % pages)
(HERE / "two-part-letters.pdf").write_bytes(w.build(root))
