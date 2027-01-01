"""lowered.docx and lowered.pdf (tests/fixtures/convert-quality).

Made up. A line with a raised 2 and a lowered one ("m² ... H₂O") and a larger
word after them, over a plain line: the lowered 2 came out as a text of its
own, and the line stood lower on the slide than on the page. Then two lines
of a form with blanks to write on, which were taken for a table.

    python3 make_lowered.py     (python-docx, and LibreOffice for the PDF)
"""
import os

from docx import Document
from docx.shared import Pt

from make_fixtures import HERE, make_pdfs


def make():
    doc = Document()
    doc.styles["Normal"].font.name, doc.styles["Normal"].font.size = "Arial", Pt(11)
    p = doc.add_paragraph()
    p.add_run("The area is 350 m")
    p.add_run("2").font.superscript = True
    p.add_run(" and water is H")
    p.add_run("2").font.subscript = True
    p.add_run("O. A ")
    p.add_run("LARGE").font.size = Pt(20)
    p.add_run(" word.")
    doc.add_paragraph("A plain line under it.")
    for words in [("Employee name: ", 3, " ID: ", 1), ("Date: ", 2, " Place: ", 2)]:
        p = doc.add_paragraph()
        for part in words:
            if isinstance(part, int):
                p.add_run("\t" * part).underline = True
            else:
                p.add_run(part)
    doc.save(os.path.join(HERE, "lowered.docx"))
    make_pdfs(("lowered.docx",))


if __name__ == "__main__":
    make()
