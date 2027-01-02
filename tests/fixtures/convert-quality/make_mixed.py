"""mixed-looks.docx and mixed-looks.pdf (tests/fixtures/convert-quality).

Made up, like make_fixtures.py's files beside it, whose parts it uses. What
these carry is what those do not: words of another look inside a plain
paragraph (bold, italic, red, larger, another family, a raised 2), in
English and in Arabic, over a line break too; and a table with a dark header, banded rows, a red
loss, a bold total and numbers against the far side.

    python3 make_mixed.py     (python-docx, and LibreOffice for the PDF)
"""
import os

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor

from make_fixtures import HERE, cell_text, make_pdfs, shade, w


def say(paragraph, text, rtl=False, bold=False, italic=False, color=None, size=None, font=None, raised=False):
    run = paragraph.add_run(text)
    run.bold, run.italic = bold or None, italic or None
    if raised:
        run.font.superscript = True
    if color:
        run.font.color.rgb = RGBColor.from_string(color)
    rpr = run._r.get_or_add_rPr()
    if font:
        rpr.insert(0, w("w:rFonts", ascii=font, hAnsi=font, cs=font))
    if size:
        run.font.size = Pt(size)
        rpr.append(w("w:szCs", val=size * 2))
    if bold and rtl:
        rpr.append(w("w:bCs"))
    if rtl:
        rpr.append(w("w:rtl"))


def make():
    doc = Document()
    normal = doc.styles["Normal"]
    normal.font.name, normal.font.size = "Arial", Pt(12)
    normal.element.rPr.rFonts.set(qn("w:cs"), "Sakkal Majalla")

    p = doc.add_paragraph()
    say(p, "The plain words come first, then ")
    say(p, "heavy words", bold=True)
    say(p, ", then ")
    say(p, "leaning words", italic=True)
    say(p, ", then ")
    say(p, "crimson words", color="C00000")
    say(p, ", then ")
    say(p, "larger words", size=16)
    say(p, " and ")
    say(p, "typewriter words", font="Courier New")
    say(p, " before the plain end of the paragraph.")

    p = doc.add_paragraph()
    say(p, "The hall is 120 m")
    say(p, "2", raised=True)
    say(p, " on the ground floor.")

    p = doc.add_paragraph()
    p._p.get_or_add_pPr().append(w("w:bidi"))
    say(p, "يبدأ السطر بكلام عادي ثم ", rtl=True)
    say(p, "كلام عريض", rtl=True, bold=True)
    say(p, " ثم ", rtl=True)
    say(p, "كلام أحمر", rtl=True, color="C00000")
    say(p, " ثم ينتهي كما بدأ.", rtl=True)

    rows = [("Item", "Note", "Amount"), ("Rent", "paid", "12,000.00"), ("Repairs", "late", "(3,400.00)"), ("Power", "paid", "1,150.00"), ("Total", "", "9,750.00")]
    table = doc.add_table(rows=len(rows), cols=3)
    table.style = "Table Grid"
    for r, row in enumerate(rows):
        for c, text in enumerate(row):
            cell = table.cell(r, c)
            loss = text.startswith("(")
            cell_text(cell, text, bold=r in (0, 4), color="FFFFFF" if r == 0 else "C00000" if loss else None)
            if c == 2:
                cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
            if r == 0:
                shade(cell, "1F4E79")
            elif r % 2 == 0:
                shade(cell, "DDEBF7")
    doc.add_paragraph()
    doc.save(os.path.join(HERE, "mixed-looks.docx"))
    make_pdfs(("mixed-looks.docx",))


if __name__ == "__main__":
    make()
