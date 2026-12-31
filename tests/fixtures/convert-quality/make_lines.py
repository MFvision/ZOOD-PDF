"""lined-words.docx and lined-words.pdf (tests/fixtures/convert-quality).

Made up. Underlined and crossed-out words, in English and in Arabic, over a
line break and in a table's cells; beside them what is no underline: the
rules of a tight table, and the line under a whole paragraph to write on.

lined-form.docx and lined-form.pdf: lines that are not all words' own. Blanks
to sign on, underlined tabs as Word makes them; an Arabic word underlined for
half of it; and a table whose last column is underlined and bold in places, on
a page the editor keeps in whole lines (its "Name: ____   Date: ____").

    python3 make_lines.py [form]     (python-docx, and LibreOffice for the PDF)
"""
import os
import sys

from docx import Document
from docx.enum.text import WD_LINE_SPACING
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor

from make_fixtures import HERE, make_pdfs, shade, w


def say(paragraph, text, rtl=False, under=False, struck=False, color=None):
    run = paragraph.add_run(text)
    run.underline = under or None
    run.font.strike = struck or None
    if color:
        run.font.color.rgb = RGBColor.from_string(color)
    if rtl:
        run._r.get_or_add_rPr().append(w("w:rtl"))


def make():
    doc = Document()
    normal = doc.styles["Normal"]
    normal.font.name, normal.font.size = "Arial", Pt(12)
    normal.element.rPr.rFonts.set(qn("w:cs"), "Sakkal Majalla")

    say(doc.add_paragraph(), "Terms of the visit", under=True)
    p = doc.add_paragraph()
    say(p, "Please come by ")
    say(p, "Thursday noon", under=True)
    say(p, " and not on ")
    say(p, "Friday", struck=True)
    say(p, ", with the papers for the yard gate, ")
    say(p, "signed and stamped by the landlord", under=True)
    say(p, " before the end.")

    p = doc.add_paragraph()
    p._p.get_or_add_pPr().append(w("w:bidi"))
    say(p, "الموعد يوم ", rtl=True)
    say(p, "الخميس ظهرا", rtl=True, under=True)
    say(p, " وليس ", rtl=True)
    say(p, "الجمعة", rtl=True, struck=True)
    say(p, " كما كتب.", rtl=True)

    # A line to write on: under the whole paragraph, wider than its words.
    p = doc.add_paragraph()
    say(p, "Name: Ahmed")
    borders = w("w:pBdr")
    borders.append(w("w:bottom", val="single", sz=4, space=0, color="000000"))
    p._p.get_or_add_pPr().append(borders)

    rows = [("Fee", "Riyals"), ("Old fee", "900"), ("New fee", "750")]
    table = doc.add_table(rows=len(rows), cols=2)
    table.style = "Table Grid"
    for r, row in enumerate(rows):
        for c, text in enumerate(row):
            cell = table.cell(r, c)
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.EXACTLY
            p.paragraph_format.line_spacing = Pt(13)
            say(p, text, under=(r, c) in ((0, 0), (2, 1)), struck=(r, c) == (1, 1), color="FFFFFF" if r == 0 else None)
            if r == 0:
                shade(cell, "1F4E79")
    doc.add_paragraph()
    doc.save(os.path.join(HERE, "lined-words.docx"))
    make_pdfs(("lined-words.docx",))


def make_form():
    doc = Document()
    normal = doc.styles["Normal"]
    normal.font.name, normal.font.size = "Arial", Pt(12)
    normal.element.rPr.rFonts.set(qn("w:cs"), "Sakkal Majalla")

    say(doc.add_paragraph(), "Name: ____________________   Date: ____________")
    p = doc.add_paragraph()
    say(p, "Signature: ")
    say(p, "\t\t\t\t", under=True)
    say(p, " (sign above)")
    p = doc.add_paragraph()
    p._p.get_or_add_pPr().append(w("w:bidi"))
    say(p, "يوم ", rtl=True)
    say(p, "الأر", rtl=True, under=True)
    say(p, "بعاء القادم", rtl=True)

    rows = [("Item", "Price", "Note"), ("Desk", "450", "new"), ("Chair", "120", "urgent")]
    for wide in (True, False):
        table = doc.add_table(rows=len(rows), cols=3)
        table.style = "Table Grid"
        table.autofit = wide
        if not wide:
            for column in table.columns:
                column.width = Pt(50)
        for r, row in enumerate(rows):
            for c, text in enumerate(row):
                cell = table.cell(r, c)
                if not wide:
                    cell.width = Pt(50)
                p = cell.paragraphs[0]
                p.paragraph_format.space_after = Pt(0)
                say(p, text, under=(r, c) == (1, 2), struck=(r, c) == (2, 1), color="C00000" if (r, c) == (2, 2) else None)
                p.runs[0].bold = (r, c) == (2, 2) or None
        doc.add_paragraph()
    doc.save(os.path.join(HERE, "lined-form.docx"))
    make_pdfs(("lined-form.docx",))


if __name__ == "__main__":
    make_form() if "form" in sys.argv else make()
