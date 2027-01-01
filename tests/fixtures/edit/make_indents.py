"""indents.pdf and indents.txt (tests/fixtures/edit).

Made up: no name, number or place in it is real. Lists as Word and LibreOffice
set them, a page in English and one in Arabic: the words of an item stand at
some distance from its number or its bullet, and where the item goes on they
stand under one another. Then paragraphs that begin a little in from their
edge, in English also an item and a paragraph that are justified, and labels
whose answers start at one place. Half of the bullets are read as Word's are,
which are letters of a symbol font: U+F0B7. indents.txt says what was typed: a
line for each paragraph and each item, and a line of dashes between the pages.

    python3 make_indents.py     (python-docx, pypdf, and LibreOffice)
"""
import os
import sys

from docx.enum.text import WD_ALIGN_PARAGRAPH as ALIGN
from docx.oxml.ns import qn
from docx.shared import Pt
from pypdf import PdfReader, PdfWriter

sys.dont_write_bytecode = True
from make_line_ends import HERE, Page, blank, printed  # noqa: E402

# The face of the bullets that are read as a symbol font's: of nothing else.
SYMBOLS = "Carlito"

ENGLISH = {
    "numbered": [
        "Open the windows of the hall in the morning, and leave them open until the first visitors stand at the door.",
        "Count the chairs",
        "Put a glass and a bottle of water at each seat, with a pen and two sheets of paper, and take away what is "
        "left from the day before, so that the long table in the middle looks the same to all who sit down at it.",
    ],
    "bulleted": [
        "The lift stays closed on the days when the workshop moves its heavy boxes between the floors.",
        "Lunch is at noon",
    ],
    "even": "Whoever comes late waits beside the desk until the speaker stops for questions, and then takes one of the "
    "seats at the back, because the door opens right beside the screen and everyone in the hall would look up.",
    "indented": "The garden behind the hall is open to all from the first of April, and the benches under the trees "
    "may be moved as long as they are put back where they stood before the gate is closed in the evening.",
    "book": "In the winter the same garden belongs to the birds. The gate stays closed, and nobody walks on the grass "
    "until the frost has left the ground. Whoever wants to look at them may do so from the windows of the library on "
    "the second floor, which has a good view of the pond and of the old trees beside it.",
    "labels": [("From", "Jeddah Road"), ("Until", "North Gate")],
}
ARABIC = {
    "numbered": [
        "افتح نوافذ القاعة في الصباح واتركها مفتوحة حتى يقف أول الزوار عند الباب وتبدأ الموظفة في كتابة الأسماء.",
        "عد الكراسي",
        "ضع كأسا وقارورة ماء أمام كل مقعد مع قلم وورقتين وارفع ما بقي من اليوم السابق حتى تبدو الطاولة الطويلة في "
        "وسط القاعة واحدة لكل من يجلس إليها من الضيوف ومن موظفي الأقسام الأخرى في ذلك اليوم.",
    ],
    "bulleted": [
        "يبقى المصعد مغلقا في الأيام التي تنقل فيها الورشة صناديقها الثقيلة بين الطوابق قبل الظهر وبعده حتى لا يتأخر "
        "أحد من الضيوف.",
        "الغداء عند الظهر",
    ],
    "even": "من يصل متأخرا ينتظر بجانب المكتب حتى يتوقف المتحدث للأسئلة ثم يأخذ أحد المقاعد الخلفية لأن الباب يفتح "
    "بجانب الشاشة مباشرة وكل من في القاعة سيرفع رأسه لينظر إلى القادم.",
    "indented": "الحديقة خلف القاعة مفتوحة للجميع من أول أبريل ويمكن نقل المقاعد التي تحت الأشجار بشرط أن تعاد إلى "
    "أماكنها قبل إغلاق البوابة في المساء.",
    "book": "وفي الشتاء تصبح الحديقة نفسها للطيور. تبقى البوابة مغلقة ولا يمشي أحد على العشب حتى يزول الصقيع عن "
    "الأرض. ومن أراد أن ينظر إليها فليفعل ذلك من نوافذ المكتبة في الطابق الثاني فهي تطل على البركة وعلى الأشجار.",
    "labels": [("العنوان", "طريق جدة"), ("الهاتف", "4471")],
}


class Lists(Page):
    def put(self, p, text, **how):
        return super().put(p, text, size=14 if self.arabic else 11, **how)

    def item(self, mark, text, font=None, **how):
        p = self.paragraph(left=18, first=-18, **how)
        mark = self.put(p, mark)
        if font:
            for which in ("w:ascii", "w:hAnsi", "w:cs"):
                mark._r.get_or_add_rPr().get_or_add_rFonts().set(qn(which), font)
        self.put(p, "\t" + text)

    def write(self):
        # LibreOffice stretches the letters of a justified line in Arabic, and
        # Word its blanks: here only the English ones are.
        words, even = self.words, None if self.arabic else ALIGN.JUSTIFY
        for k, text in enumerate(words["numbered"], 1):
            self.item(f"{k}.", text)
            self.typed.append(f"{k}. {text}")
        self.gap()
        for text in words["bulleted"]:
            self.item("•", text, SYMBOLS if self.arabic else None)
            self.typed.append(f"• {text}")
        self.gap()
        self.item("•", words["even"], None if self.arabic else SYMBOLS, align=even)
        self.typed.append("• " + words["even"])
        self.gap()
        for name, align in (("indented", None), ("book", even)):
            self.put(self.paragraph(first=24, after=8, align=align), words[name])
            self.typed.append(words[name])
        for label, said in words["labels"]:
            p = self.paragraph()
            p.paragraph_format.tab_stops.add_tab_stop(Pt(50 if self.arabic else 40))
            self.put(p, f"{label}:\t{said}")
            self.typed.append(f"{label}: {said}")


def as_symbols(name):
    """Has every letter of the face SYMBOLS read as Word's bullet is."""
    path = os.path.join(HERE, f"{name}.pdf")
    reader = PdfReader(path)
    writer = PdfWriter(clone_from=reader)
    for page in writer.pages:
        for font in page["/Resources"]["/Font"].values():
            font = font.get_object()
            if SYMBOLS in font["/BaseFont"]:
                says = font["/ToUnicode"].get_object()
                says.set_data(says.get_data().replace(b"<2022>", b"<F0B7>"))
    writer.write(path)


def make():
    doc = blank()
    pages = []
    for words, arabic in ((ENGLISH, False), (ARABIC, True)):
        if pages:
            doc.add_page_break()
        page = Lists(doc, words, arabic)
        page.write()
        pages.append(page.typed)
    printed(doc, "indents", pages)
    as_symbols("indents")


if __name__ == "__main__":
    make()
