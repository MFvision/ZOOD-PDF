"""Made-up files for the conversion-quality checks (tests/fixtures/convert-quality).

Nothing here is a real document: every name, figure and date is invented.
They carry what a conversion most often gets wrong, fonts and tables:

  deck-fonts.pptx   a deck whose title and body use the theme's fonts
                    (+mj-lt, +mn-lt and the theme's complex-script face),
                    a text box in an explicit Latin font (Times New Roman)
                    and an explicit Arabic one (cs "Sakkal Majalla"), bold,
                    italic, sizes, colours, right-to-left paragraphs,
                    bullets, a table on a slide and a picture.
  doc-tables.docx   a document with a table that has a header row, shading,
                    borders, a cell spanning columns and one spanning rows,
                    numbers; a right-to-left table (bidiVisual); a nested
                    table; and a table long enough to run over two pages.
  deck-fonts.pdf, doc-tables.pdf
                    the two above printed to PDF by LibreOffice (another
                    producer than ZOOD), for the PDF → Office direction.

    python3 make_fixtures.py          (python-pptx, python-docx, pillow)
    python3 make_fixtures.py --pdf    also the PDFs (needs LibreOffice)
"""
import copy
import io
import os
import subprocess
import sys
import tempfile

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.dml.color import RGBColor as PRGB
from pptx.oxml.ns import qn as pqn
from pptx.util import Emu, Inches, Pt as PPt
from lxml import etree

HERE = os.path.dirname(os.path.abspath(__file__))
A = "http://schemas.openxmlformats.org/drawingml/2006/main"


# ---------------------------------------------------------------- the deck

def picture_png():
    image = Image.new("RGB", (240, 160), (0, 122, 255))
    draw = ImageDraw.Draw(image)
    draw.ellipse((70, 30, 170, 130), fill=(255, 204, 0))
    draw.rectangle((0, 140, 240, 160), fill=(52, 199, 89))
    out = io.BytesIO()
    image.save(out, "PNG")
    out.seek(0)
    return out


def run_fonts(run, latin=None, cs=None):
    rpr = run._r.get_or_add_rPr()
    for tag, face in (("a:latin", latin), ("a:cs", cs)):
        if face:
            el = etree.SubElement(rpr, pqn(tag))
            el.set("typeface", face)


def set_rtl(paragraph, algn="r"):
    ppr = paragraph._p.get_or_add_pPr()
    ppr.set("rtl", "1")
    ppr.set("algn", algn)


def theme_fonts(prs, major_latin, minor_latin, major_cs, minor_cs):
    """The deck's theme names its own faces, as a company template does."""
    master = prs.slide_masters[0]
    theme_part = next(rel.target_part for rel in master.part.rels.values() if rel.reltype.endswith("/theme"))
    root = etree.fromstring(theme_part.blob)
    scheme = root.find(f".//{{{A}}}fontScheme")
    for kind, latin, cs in (("majorFont", major_latin, major_cs), ("minorFont", minor_latin, minor_cs)):
        font = scheme.find(f"{{{A}}}{kind}")
        font.find(f"{{{A}}}latin").set("typeface", latin)
        font.find(f"{{{A}}}cs").set("typeface", cs)
    theme_part._blob = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def make_deck():
    prs = Presentation()
    theme_fonts(prs, "Georgia", "Verdana", "Traditional Arabic", "Tahoma")

    # 1: title and body placeholders, in the theme's fonts.
    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "Quarterly Review"
    body = slide.placeholders[1].text_frame
    body.text = "Revenue grew in every region"
    for line in ("Costs stayed flat", "Two new branches opened"):
        body.add_paragraph().text = line
    p = body.add_paragraph()
    p.level = 1
    r = p.add_run()
    r.text = "Second level, bold and italic"
    r.font.bold = True
    r.font.italic = True

    # 2: explicit faces, sizes and colours, in text boxes.
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    box = slide.shapes.add_textbox(Inches(0.6), Inches(0.5), Inches(8.5), Inches(1.2)).text_frame
    r = box.paragraphs[0].add_run()
    r.text = "Times heading at thirty-two"
    r.font.size = PPt(32)
    r.font.bold = True
    r.font.color.rgb = PRGB(0xC0, 0x39, 0x2B)
    run_fonts(r, latin="Times New Roman")
    box = slide.shapes.add_textbox(Inches(0.6), Inches(1.9), Inches(8.5), Inches(1.6)).text_frame
    box.word_wrap = True
    p = box.paragraphs[0]
    for text, bold, italic in (("Courier body at eighteen, ", False, False), ("with italic words", False, True), (" and bold ones.", True, False)):
        r = p.add_run()
        r.text = text
        r.font.size = PPt(18)
        r.font.bold = bold
        r.font.italic = italic
        r.font.color.rgb = PRGB(0x1F, 0x4E, 0x79)
        run_fonts(r, latin="Courier New")
    box = slide.shapes.add_textbox(Inches(0.6), Inches(3.8), Inches(8.5), Inches(2.4)).text_frame
    box.word_wrap = True
    p = box.paragraphs[0]
    set_rtl(p)
    r = p.add_run()
    r.text = "عنوان بخط سكّال مجلّة"
    r.font.size = PPt(30)
    r.font.bold = True
    r.font.color.rgb = PRGB(0x0B, 0x6E, 0x4F)
    run_fonts(r, latin="Arial", cs="Sakkal Majalla")
    p = box.add_paragraph()
    set_rtl(p)
    r = p.add_run()
    r.text = "فقرة عربية بخط تاهوما فيها رقم 2026 وكلمة Report بالإنجليزية."
    r.font.size = PPt(20)
    run_fonts(r, latin="Arial", cs="Tahoma")

    # 3: an Arabic slide in the theme's faces, with bullets.
    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "مراجعة الربع الثالث"
    set_rtl(slide.shapes.title.text_frame.paragraphs[0], "ctr")
    body = slide.placeholders[1].text_frame
    for k, line in enumerate(("ارتفعت الإيرادات في كل المناطق", "بقيت التكاليف ثابتة", "افتُتح فرعان جديدان")):
        p = body.paragraphs[0] if k == 0 else body.add_paragraph()
        p.text = line
        set_rtl(p)

    # 4: a table and a picture.
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    rows = [("Branch", "Staff", "Sales (SR)"), ("Riyadh", "42", "1,250,000.50"), ("Jeddah", "31", "980,400.00"), ("Dammam", "18", "455,120.75")]
    shape = slide.shapes.add_table(len(rows), 3, Inches(0.6), Inches(0.6), Inches(6.0), Inches(2.0))
    table = shape.table
    table.columns[0].width = Inches(2.4)
    table.columns[1].width = Inches(1.2)
    table.columns[2].width = Inches(2.4)
    for r_i, row in enumerate(rows):
        for c_i, text in enumerate(row):
            cell = table.cell(r_i, c_i)
            cell.text = text
            run = cell.text_frame.paragraphs[0].runs[0]
            run.font.size = PPt(14)
            run_fonts(run, latin="Arial")
    rows = [("الفرع", "الموظفون", "المبيعات"), ("الرياض", "42", "1,250,000.50"), ("جدة", "31", "980,400.00")]
    shape = slide.shapes.add_table(len(rows), 3, Inches(0.6), Inches(3.2), Inches(6.0), Inches(1.5))
    table = shape.table
    shape._element.graphic.graphicData.tbl.tblPr.set("rtl", "1")
    for r_i, row in enumerate(rows):
        for c_i, text in enumerate(row):
            cell = table.cell(r_i, c_i)
            cell.text = text
            p = cell.text_frame.paragraphs[0]
            set_rtl(p)
            p.runs[0].font.size = PPt(14)
            run_fonts(p.runs[0], latin="Arial", cs="Arial")
    slide.shapes.add_picture(picture_png(), Inches(7.0), Inches(0.6), Inches(2.4), Inches(1.6))
    prs.save(os.path.join(HERE, "deck-fonts.pptx"))


# ------------------------------------------------------------ the document

def w(tag, **attrs):
    el = OxmlElement(tag)
    for name, value in attrs.items():
        el.set(qn(f"w:{name}"), str(value))
    return el


def shade(cell, fill):
    cell._tc.get_or_add_tcPr().append(w("w:shd", val="clear", color="auto", fill=fill))


def repeat_header(row):
    row._tr.get_or_add_trPr().append(w("w:tblHeader"))


def cell_text(cell, text, bold=False, rtl=False, font=None, color=None):
    p = cell.paragraphs[0]
    run = p.add_run(text)
    run.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color)
    rpr = run._r.get_or_add_rPr()
    if font:
        fonts = w("w:rFonts", ascii=font, hAnsi=font, cs=font)
        rpr.insert(0, fonts)
    if rtl:
        p._p.get_or_add_pPr().append(w("w:bidi"))
        rpr.append(w("w:rtl"))
        if bold:
            rpr.append(w("w:bCs"))


def make_document():
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "Arial"
    style.font.size = Pt(11)
    style.element.rPr.rFonts.set(qn("w:cs"), "Arial")

    doc.add_heading("Branch report", level=1)
    doc.add_paragraph("A table with a header row, a cell across two columns and a cell down two rows.")

    # 1: header, shading, borders, a column span and a row span, numbers.
    table = doc.add_table(rows=5, cols=4)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    header = ("Region", "Branch", "Staff", "Sales (SR)")
    for c, text in enumerate(header):
        cell_text(table.cell(0, c), text, bold=True, color="FFFFFF")
        shade(table.cell(0, c), "1F4E79")
    repeat_header(table.rows[0])
    data = [("Central", "Riyadh", "42", "1,250,000.50"), ("", "Qassim", "12", "310,900.00"), ("West", "Jeddah", "31", "980,400.00")]
    for r, row in enumerate(data, start=1):
        for c, text in enumerate(row):
            if text:
                cell_text(table.cell(r, c), text)
    table.cell(1, 0).merge(table.cell(2, 0))  # Central, down two rows
    total = table.cell(4, 0).merge(table.cell(4, 2))  # Total, across three columns
    cell_text(total, "Total", bold=True)
    cell_text(table.cell(4, 3), "2,541,300.50", bold=True)
    for c in range(4):
        shade(table.cell(4, c), "DDEBF7")

    doc.add_paragraph()
    p = doc.add_paragraph()
    p._p.get_or_add_pPr().append(w("w:bidi"))
    run = p.add_run("جدول من اليمين إلى اليسار: عموده الأول على اليمين.")
    run._r.get_or_add_rPr().append(w("w:rtl"))

    # 2: a right-to-left table.
    table = doc.add_table(rows=4, cols=3)
    table.style = "Table Grid"
    table._tbl.tblPr.append(w("w:bidiVisual"))
    rows = [("الفرع", "الموظفون", "المبيعات"), ("الرياض", "42", "1,250,000.50"), ("جدة", "31", "980,400.00"), ("الدمام", "18", "455,120.75")]
    for r, row in enumerate(rows):
        for c, text in enumerate(row):
            cell_text(table.cell(r, c), text, bold=r == 0, rtl=True)
            if r == 0:
                shade(table.cell(r, c), "E2EFDA")

    doc.add_paragraph()
    doc.add_paragraph("A table inside a table:")

    # 3: a nested table.
    outer = doc.add_table(rows=1, cols=2)
    outer.style = "Table Grid"
    cell_text(outer.cell(0, 0), "Outer left cell")
    inner = outer.cell(0, 1).add_table(rows=2, cols=2)
    inner.style = "Table Grid"
    for r, row in enumerate((("Inner A1", "Inner B1"), ("Inner A2", "Inner B2"))):
        for c, text in enumerate(row):
            cell_text(inner.cell(r, c), text)

    doc.add_page_break()
    doc.add_paragraph("A long table that runs onto the next page; its header row repeats.")

    # 4: sixty rows, over two pages.
    table = doc.add_table(rows=61, cols=3)
    table.style = "Table Grid"
    for c, text in enumerate(("No.", "Item", "Amount")):
        cell_text(table.cell(0, c), text, bold=True)
        shade(table.cell(0, c), "D9D9D9")
    repeat_header(table.rows[0])
    for r in range(1, 61):
        cell_text(table.cell(r, 0), str(r))
        cell_text(table.cell(r, 1), f"Item number {r}")
        cell_text(table.cell(r, 2), f"{r * 137.25:,.2f}")
    doc.save(os.path.join(HERE, "doc-tables.docx"))


# ---------------------------------------------------------------- the PDFs

STAND_INS = {
    "Georgia": "Liberation Serif",
    "Verdana": "Liberation Sans",
    "Traditional Arabic": "Amiri",
    "Sakkal Majalla": "Amiri",
    "Tahoma": "Noto Sans Arabic",
    "Arial": "Liberation Sans",
    "Calibri": "Carlito",
}


def make_pdfs(names=("deck-fonts.pptx", "doc-tables.docx")):
    """LibreOffice prints the files; the repo's own OFL faces stand in for the Arabic ones."""
    fonts = os.path.normpath(os.path.join(HERE, "..", "..", "fonts"))
    with tempfile.TemporaryDirectory() as tmp:
        config = os.path.join(tmp, "fonts.conf")
        with open(config, "w") as f:
            f.write(
                '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>'
                f"<dir>{fonts}</dir><dir>/usr/share/fonts</dir><cachedir>{tmp}/cache</cachedir>"
                + "".join(
                    f"<alias binding=\"same\"><family>{asked}</family><prefer><family>{given}</family></prefer></alias>"
                    for asked, given in STAND_INS.items()
                )
                + "</fontconfig>"
            )
        env = dict(os.environ, FONTCONFIG_FILE=config, HOME=tmp)
        for name in names:
            subprocess.run(
                ["soffice", f"-env:UserInstallation=file://{tmp}/profile", "--headless", "--convert-to", "pdf", "--outdir", HERE, os.path.join(HERE, name)],
                check=True,
                env=env,
                stdout=subprocess.DEVNULL,
            )


if __name__ == "__main__":
    make_deck()
    make_document()
    if "--pdf" in sys.argv:
        make_pdfs()
