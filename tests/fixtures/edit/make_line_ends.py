"""line-ends.pdf and line-ends.txt (tests/fixtures/edit).

Made up: no name, number or place in it is real. Pages whose lines end where
their writer ended them, in English and in Arabic: the head of a letter, an
address, labels and what they say, lists, a signature, a table with rules and
a dark heading row, one with none, and between them paragraphs that end where
the room does. line-ends.txt says what was typed: a line for each paragraph,
each cell and each line ended with the Enter key, and a line of dashes between
two pages.

    python3 make_line_ends.py     (python-docx, and LibreOffice for the PDF)
"""
import os
import subprocess
import sys
import tempfile

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH as ALIGN
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "convert-quality"))
sys.dont_write_bytecode = True
from make_fixtures import shade, w  # noqa: E402

FONTS = os.path.join(HERE, "..", "..", "fonts")

ENGLISH = {
    "head": ["Olive Yard Supplies", "12 Long Market Road", "Gate 4", "Riyadh 11564"],
    "labels": [("Date", "1 May 2027"), ("Ref", "4471"), ("Subject", "Repairs to the yard gate")],
    "greeting": "Dear Ms Haddad,",
    "body": [
        "The gate of the yard was looked at on Monday, and two of its four hinges have to be replaced before "
        "the summer. Our workshop has them in store and can fit them in one morning, so that the yard stays "
        "open for the rest of the day.",
        "Please tell us which day suits you. The price below holds until the end of June.",
    ],
    "items": [
        "Take off the old hinges and clean the posts, with the gate held up by two of our men while they work.",
        "Fit the new hinges",
        "Paint the posts, and leave the gate closed until the paint is dry on both sides of it, which takes a day.",
    ],
    "after": "Both sides of the gate stay as they are.",
    "close": ["Yours sincerely,", "Omar Saleh", "Yard Manager", "Olive Yard Supplies"],
    "table": [
        ["Item", "Quantity", "Price", "Note"],
        ["Hinge", "2", "450", "in store"],
        ["Post paint", "1", "120", "grey, two coats on each side of both posts"],
        ["Work", "4 hours", "900", "one morning"],
        ["Total", "", "1470", "paid in June"],
    ],
    "plain": [
        ["Day", "From", "To", "Who"],
        ["Monday", "8:00", "12:00", "Omar Saleh"],
        ["Tuesday", "8:00", "10:30", "Lina Fahad"],
        ["Thursday", "13:00", "17:00", "Noor Majed"],
    ],
}
ARABIC = {
    "head": ["مؤسسة ساحة الزيتون", "طريق السوق الطويل ١٢", "بوابة 4", "الرياض 11564"],
    "labels": [("التاريخ", "1 مايو 2027"), ("الرقم", "4471"), ("الموضوع", "إصلاح بوابة الساحة")],
    "greeting": "السيدة نادية المحترمة،",
    "body": [
        "اطلعنا يوم الاثنين على بوابة الساحة، ووجدنا أن اثنتين من مفصلاتها الأربع تحتاجان إلى تبديل قبل الصيف. "
        "المفصلات متوفرة في ورشتنا ويمكن تركيبها في صباح واحد، فتبقى الساحة مفتوحة بقية اليوم.",
        "نرجو إبلاغنا باليوم المناسب لكم. السعر أدناه صالح حتى نهاية يونيو.",
    ],
    "items": [
        "فك المفصلات القديمة وتنظيف الأعمدة، بينما يرفع اثنان من رجالنا البوابة حتى ينتهي العمل كله.",
        "تركيب المفصلات الجديدة",
        "دهان الأعمدة، وترك البوابة مغلقة حتى يجف الدهان على الجانبين، وهذا يأخذ يوما كاملا تقريبا.",
    ],
    "after": "يبقى جانبا البوابة كما هما.",
    "close": ["وتفضلوا بقبول التحية،", "عمر صالح", "مدير الساحة", "مؤسسة ساحة الزيتون"],
    "table": [
        ["البند", "الكمية", "السعر", "ملاحظة"],
        ["مفصلة", "2", "450", "متوفرة"],
        ["دهان الأعمدة", "1", "120", "رمادي، طبقتان على كل جانب من العمودين"],
        ["العمل", "4 ساعات", "900", "صباح واحد"],
        ["المجموع", "", "1470", "يدفع في يونيو"],
    ],
    "plain": [
        ["اليوم", "من", "إلى", "الاسم"],
        ["الاثنين", "8:00", "12:00", "عمر صالح"],
        ["الثلاثاء", "8:00", "10:30", "لينا فهد"],
        ["الخميس", "13:00", "17:00", "نور ماجد"],
    ],
}


class Page:
    """Writes one page, and keeps what was typed on it."""

    def __init__(self, doc, words, arabic):
        self.doc, self.words, self.arabic, self.typed = doc, words, arabic, []

    def paragraph(self, where=None, after=0, left=0, first=0, align=None):
        p = (where or self.doc).add_paragraph()
        form = p.paragraph_format
        form.space_before, form.space_after, form.line_spacing = Pt(0), Pt(after), 1.0
        form.left_indent, form.first_line_indent = Pt(left), Pt(first)
        if self.arabic:
            p._p.get_or_add_pPr().append(w("w:bidi"))
        if align is not None:
            p.alignment = align
        return p

    def put(self, p, text, bold=False, size=11, color=None):
        run = p.add_run(text)
        run.font.size, run.bold = Pt(size), bold or None
        rpr = run._r.get_or_add_rPr()
        rpr.append(w("w:szCs", val=2 * size))
        if bold:
            rpr.append(w("w:bCs"))
        if color:
            run.font.color.rgb = RGBColor.from_string(color)
        if self.arabic:
            rpr.append(w("w:rtl"))
        return run

    def say(self, text, **how):
        self.put(self.paragraph(after=how.pop("after", 0)), text, **how)
        self.typed.append(text)

    def gap(self):
        self.paragraph(after=2)

    def letter(self):
        words = self.words
        # Ended with Shift and Enter, as addresses often are.
        p = self.paragraph()
        for k, line in enumerate(words["head"]):
            if k:
                p.runs[-1].add_break()
            self.put(p, line)
            self.typed.append(line)
        self.gap()
        for label, said in words["labels"]:
            p = self.paragraph()
            self.put(p, label + ":", bold=True)
            self.put(p, " " + said)
            self.typed.append(f"{label}: {said}")
        self.gap()
        self.say(words["greeting"], after=8)
        for text in words["body"]:
            self.say(text, after=8)
        for k, text in enumerate(words["items"], 1):
            self.put(self.paragraph(left=18, first=-18), f"{k}.\t{text}")
            self.typed.append(f"{k}. {text}")
        self.say(words["after"])
        self.gap()
        for line in words["close"]:
            self.say(line)

    def tables(self):
        for rows, ruled in ((self.words["table"], True), (self.words["plain"], False)):
            table = self.doc.add_table(rows=len(rows), cols=len(rows[0]))
            if ruled:
                table.style = "Table Grid"
            if self.arabic:
                table._tbl.tblPr.append(w("w:bidiVisual"))
            for r, row in enumerate(rows):
                for c, text in enumerate(row):
                    cell = table.cell(r, c)
                    cell._tc.remove(cell.paragraphs[0]._p)
                    dark = ruled and r == 0
                    self.put(self.paragraph(cell), text, bold=r == 0, color="FFFFFF" if dark else None)
                    if dark:
                        shade(cell, "1F4E79")
                    if text:
                        self.typed.append(text)
            self.gap()


def blank():
    """A document of pages like those of a letter, in the faces of the repository."""
    doc = Document()
    for section in doc.sections:
        section.page_width, section.page_height = Pt(595), Pt(842)
        section.left_margin = section.right_margin = Pt(72)
    normal = doc.styles["Normal"]
    normal.font.name = "Arial"
    normal.element.rPr.rFonts.set(qn("w:cs"), "Amiri")
    return doc


def printed(doc, name, typed):
    """Writes name.pdf and, for what was typed on each page, name.txt."""
    with open(os.path.join(HERE, f"{name}.txt"), "w", encoding="utf-8") as out:
        out.write("\n---\n".join("\n".join(page) for page in typed) + "\n")
    with tempfile.TemporaryDirectory() as home:
        source = os.path.join(home, f"{name}.docx")
        doc.save(source)
        config = os.path.join(home, "fonts.conf")
        with open(config, "w", encoding="utf-8") as out:
            out.write(
                '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>'
                f"<dir>{FONTS}</dir><dir>/usr/share/fonts</dir><cachedir>{home}/cache</cachedir></fontconfig>"
            )
        subprocess.run(
            ["soffice", f"-env:UserInstallation=file://{home}/profile", "--headless", "--convert-to", "pdf", "--outdir", HERE, source],
            check=True, env={**os.environ, "HOME": home, "FONTCONFIG_FILE": config}, stdout=subprocess.DEVNULL, timeout=170,
        )


def make():
    doc = blank()
    pages = []
    for words, arabic in ((ENGLISH, False), (ARABIC, True)):
        for part in ("letter", "tables"):
            if pages:
                doc.add_page_break()
            page = Page(doc, words, arabic)
            getattr(page, part)()
            pages.append(page.typed)
    printed(doc, "line-ends", pages)


if __name__ == "__main__":
    make()
