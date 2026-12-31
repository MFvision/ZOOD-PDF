#!/usr/bin/env python3
"""Scanned forms for the tests of forms.detect (docs/backlog/owner-notes-2026-12-31.md, N1).

Each file is what a scanner or a phone hands over: a PDF whose pages are one
picture each, with no text and no lines of its own. Everything on them is made
up. The true places of the blanks, and the words on each page with their
places (what a reader of the page would hand over), go to truth.json beside
the files: the engine is scored against them (warraq-core/tests/
tool_forms_scanned.rs), clean and worn.

  first      the forms the detector was built on
  held-out   drawn after it was written, with other fonts, sizes, line weights
             and layouts: what it scored on them before and after it was
             changed for them is in docs/testing/scanned-forms.md
  later      drawn after it was changed for those, the same way

A file is worn in one of these ways, on top of its JPEG:
  a   turned 0.7 degrees, noisy, speckled, a little blurred, JPEG quality 35
  b   turned -1.8 degrees, faint, a shadowed edge, broken lines, quality 35
  c   a copier's pure black and white, turned 1.1 degrees, speckled
  d   a phone's photo of the sheet on a dark table: seen at an angle, lit from
      one side, the page as many points wide as the photo has pixels
  e   scanned small, 110 dots an inch, and turned -2.6 degrees

Run from the repository root (needs Pillow with raqm, for the Arabic):
  python3 tests/fixtures/forms-scanned/make.py
  python3 tests/fixtures/forms-scanned/make.py --only ar-lines --out /tmp/x --seed 7
"""
import argparse
import json
import math
import random
import zlib
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent.parent
FONTS = REPO / "tests" / "fonts"

# Drawn this fine, then reduced: the edges of a line come out grey, as a
# scanner's do.
DRAW_DPI = 600
A4 = (595.28, 841.89)
LETTER = (612.0, 792.0)

FACES = {
    "noto": "NotoSans-Variable.ttf",
    "inter": "static/Inter-Regular-static.ttf",
    "amiri": "Amiri-Regular.ttf",
    "amiri-bold": "Amiri-Bold.ttf",
    "naskh": "static/NotoNaskhArabic-Regular-static.ttf",
    "cairo": "static/Cairo-Regular-static.ttf",
    "noto-ar": "static/NotoSansArabic-Regular-static.ttf",
    "plex": "IBMPlexSansArabic-Regular.ttf",
    "tajawal": "Tajawal-Regular.ttf",
    "scheherazade": "ScheherazadeNew-Regular.ttf",
    "vazirmatn": "static/Vazirmatn-Regular-static.ttf",
}

_fonts = {}


def face(name, size):
    key = (name, round(size * DRAW_DPI / 72))
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(str(FONTS / FACES[name]), key[1])
    return _fonts[key]


def arabic(text):
    return any("\u0600" <= c <= "\u06ff" for c in text)


class Sheet:
    """A page drawn in points, y down, which keeps the truth about itself."""

    def __init__(self, size=A4, rng=None, broken=0.0):
        self.size = size
        self.k = DRAW_DPI / 72
        self.image = Image.new("L", (round(size[0] * self.k), round(size[1] * self.k)), 255)
        self.draw = ImageDraw.Draw(self.image)
        self.blanks = []
        self.words = []
        self.rng = rng or random.Random(1)
        # The share of every ruled line lost to a worn copy.
        self.broken = broken

    # ---- ink

    def text(self, x, y, text, size=11, font="noto", anchor="start", ink=0, underline=False, dir=None):
        """`text` with its baseline at y. x is where it starts: its left edge in
        English, its right edge in Arabic; `anchor="middle"` centres it, `"left"`
        and `"right"` say the edge. Returns its [x0, top, x1, bottom]."""
        rtl = arabic(text) if dir is None else dir == "rtl"
        f = face(font, size)
        space = f.getlength(" ") / self.k
        parts = text.split(" ")
        widths = [self._width(f, w) for w in parts]
        total = sum(widths) + space * (len(parts) - 1)
        if anchor == "middle":
            left = x - total / 2
        elif anchor == "right" or (anchor == "start" and rtl):
            left = x - total
        else:
            left = x
        at = left + total if rtl else left
        box = [left, y - size, left + total, y + 0.3 * size]
        for word, width in zip(parts, widths):
            x0 = at - width if rtl else at
            kwargs = {"direction": "rtl", "language": "ar"} if arabic(word) else {"direction": "ltr"}
            self.draw.text((x0 * self.k, y * self.k), word, font=f, fill=ink, anchor="ls", **kwargs)
            b = self.draw.textbbox((x0 * self.k, y * self.k), word, font=f, anchor="ls", **kwargs)
            if word.strip():
                self.words.append({"text": word, "bbox": [round(v / self.k, 1) for v in b]})
            at = x0 - space if rtl else x0 + width + space
        if underline:
            self.rule(left, y + 0.22 * size, left + total, y + 0.22 * size, 0.7)
        return box

    def marks(self, x, y, text, size=11, font="noto", ink=0):
        """Underscores or full stops typed as a line to write on, starting at x:
        no reader hands them over as words. Returns where they end."""
        f = face(font, size)
        self.draw.text((x * self.k, y * self.k), text, font=f, fill=ink, anchor="ls", direction="ltr")
        return x + f.getlength(text, direction="ltr") / self.k

    def _width(self, f, word):
        kwargs = {"direction": "rtl", "language": "ar"} if arabic(word) else {"direction": "ltr"}
        return f.getlength(word, **kwargs) / self.k

    def rule(self, x0, y0, x1, y1, width=0.6, ink=0, breaks=True):
        """A straight line along an axis, with pieces missing when the page is worn."""
        self._bar(x0, y0, x1, y1, width, ink)
        if not (self.broken and breaks):
            return
        length = max(abs(x1 - x0), abs(y1 - y0))
        lost = 0.0
        while lost < self.broken * length:
            gap = self.rng.uniform(0.6, 3.2)
            at = self.rng.uniform(0, max(0.1, length - gap))
            lost += gap
            if abs(y1 - y0) < abs(x1 - x0):
                self._bar(min(x0, x1) + at, y0, min(x0, x1) + at + gap, y0, width + 0.5, 255)
            else:
                self._bar(x0, min(y0, y1) + at, x0, min(y0, y1) + at + gap, width + 0.5, 255)

    def _bar(self, x0, y0, x1, y1, width, ink):
        h = width / 2
        if abs(y1 - y0) < abs(x1 - x0):
            r = [min(x0, x1), y0 - h, max(x0, x1), y0 + h]
        else:
            r = [x0 - h, min(y0, y1), x0 + h, max(y0, y1)]
        px = [round(v * self.k) for v in r]
        px[2] = max(px[2] - 1, px[0])
        px[3] = max(px[3] - 1, px[1])
        self.draw.rectangle(px, fill=ink)

    def dots(self, x0, y, x1, step=3.0, size=0.9, ink=0):
        """A dotted leader: dots of `size` points every `step`, on the baseline y."""
        x = x0
        while x < x1:
            r = size / 2
            self.draw.ellipse(
                [(x - r) * self.k, (y - 2 * r) * self.k, (x + r) * self.k, y * self.k], fill=ink
            )
            x += step

    def dashes(self, x0, y, x1, on=4.0, off=2.5, width=0.7, ink=0):
        x = x0
        while x < x1:
            self._bar(x, y, min(x + on, x1), y, width, ink)
            x += on + off

    def frame(self, x0, y0, x1, y1, width=0.7, fill=None, ink=0):
        if fill is not None:
            self.draw.rectangle([v * self.k for v in (x0, y0, x1, y1)], fill=fill)
        self.rule(x0, y0, x1, y0, width, ink)
        self.rule(x0, y1, x1, y1, width, ink)
        self.rule(x0, y0, x0, y1, width, ink)
        self.rule(x1, y0, x1, y1, width, ink)

    def ring(self, cx, cy, r, width=0.7, ink=0):
        k = self.k
        self.draw.ellipse(
            [(cx - r) * k, (cy - r) * k, (cx + r) * k, (cy + r) * k],
            outline=ink,
            width=max(1, round(width * k)),
        )

    # ---- blanks: what is drawn, and what is true

    def blank(self, shape, rect, label, kind="text", comb=None, also=None):
        """`also` is the same label in the form's other language."""
        self.blanks.append(
            {
                "shape": shape,
                "kind": kind,
                "rect": [round(v, 1) for v in rect],
                "label": label,
                **({"also": also} if also else {}),
                **({"comb": comb} if comb else {}),
            }
        )

    def write_line(self, x0, y, x1, label, kind="text", width=0.6, how="line", **ink):
        """A line to write on, ruled, dotted or dashed."""
        if how == "dots":
            self.dots(x0, y, x1, **ink)
        elif how == "dashes":
            self.dashes(x0, y, x1, **ink)
        else:
            self.rule(x0, y, x1, y, width)
        self.blank("dots" if how in ("dots", "dashes") else "line", [x0, y - 16, x1, y], label, kind)

    def write_box(self, x0, y0, x1, y1, label, kind="text", width=0.7):
        self.frame(x0, y0, x1, y1, width)
        self.blank("box", [x0, y0, x1, y1], label, kind)

    def tick(self, x, y, side, label, width=0.7):
        """A tick box with its top-left corner at x, y."""
        self.frame(x, y, x + side, y + side, width)
        self.blank("tick", [x, y, x + side, y + side], label, "checkbox")

    def option(self, cx, cy, r, label, width=0.7):
        self.ring(cx, cy, r, width)
        self.blank("circle", [cx - r, cy - r, cx + r, cy + r], label, "checkbox")

    def comb(self, x, y, n, w, h, label, width=0.6, gap=0.0, dividers=1.0, kind="text", also=None):
        """A row of n letter boxes: joined, apart by `gap`, or with short dividers."""
        end = x + n * w + (n - 1) * gap
        if gap:
            for i in range(n):
                self.frame(x + i * (w + gap), y, x + i * (w + gap) + w, y + h, width)
        else:
            self.rule(x, y + h, end, y + h, width)
            if dividers >= 1:
                self.rule(x, y, end, y, width)
            for i in range(n + 1):
                self.rule(x + i * w, y + h * (1 - dividers), x + i * w, y + h, width)
        self.blank("comb", [x, y, end, y + h], label, kind, comb=n, also=also)


# ------------------------------------------------------------------ first set


def logo(s, cx, cy, r=20):
    """A made-up mark: a ring, a star and a bar."""
    s.ring(cx, cy, r, 1.6)
    points = []
    for i in range(10):
        a = math.pi * i / 5 - math.pi / 2
        d = r * (0.62 if i % 2 == 0 else 0.26)
        points.append(((cx + d * math.cos(a)) * s.k, (cy + d * math.sin(a)) * s.k))
    s.draw.polygon(points, fill=0)


EN_TEXT = (
    "This request is kept by the club for one season and then destroyed . Answer every line in "
    "capital letters and return the page to the front desk before the first day of the course . "
    "A page that is not complete is sent back . Fees are paid at the desk and are not returned "
    "after the course has started . Parking is behind the building , next to the north gate ."
).split()
AR_TEXT = (
    "يحتفظ النادي بهذا الطلب موسما واحدا ثم يتلفه ، وتكتب الإجابات بخط واضح وتعاد الصفحة إلى مكتب "
    "الاستقبال قبل أول يوم من الدورة . كل صفحة غير مكتملة تعاد إلى صاحبها ، والرسوم تدفع عند المكتب "
    "ولا ترد بعد بداية الدورة ، والمواقف خلف المبنى بجوار البوابة الشمالية ."
).split()


def paragraph(s, x0, y, x1, words, size, font, leading=1.45, first=0, lines=None, ink=30):
    """Printed text from x0 to x1; returns the baseline after it."""
    f = face(font, size)
    space = f.getlength(" ") / s.k
    rtl = arabic("".join(words[:3]))
    line, used, k, n = [], 0.0, first, 0
    while lines is None or n < lines:
        word = words[k % len(words)]
        w = s._width(f, word)
        if line and used + space + w > x1 - x0:
            s.text(x1 if rtl else x0, y, " ".join(line), size, font, ink=ink)
            y += size * leading
            n += 1
            line, used = [], 0.0
            if lines is None and k - first >= len(words):
                return y
            continue
        line.append(word)
        used += w + (space if len(line) > 1 else 0)
        k += 1
        if lines is None and k - first >= len(words):
            s.text(x1 if rtl else x0, y, " ".join(line), size, font, ink=ink)
            return y + size * leading
    return y


def en_lines(s):
    """English: ruled lines after their labels, some two to a row, a signature line named under it."""
    logo(s, 86, 62)
    s.text(118, 58, "Harbour Sailing Club", 15)
    s.text(118, 74, "North Quay , Gate 4", 8.5)
    s.rule(56, 92, 540, 92, 1.8)
    s.text(297, 124, "Course registration", 17, anchor="middle", underline=True)
    y = 160
    for label, kind in [("Full name:", "text"), ("Address:", "text"), ("Email:", "text")]:
        b = s.text(56, y, label, 11)
        s.write_line(b[2] + 8, y + 1.5, 540, label, kind)
        y += 27
    for left, right in [(("Phone:", "text"), ("Date of birth:", "date")), (("City:", "text"), ("Post code:", "text"))]:
        b = s.text(56, y, left[0], 11)
        s.write_line(b[2] + 8, y + 1.5, 285, *left)
        b = s.text(302, y, right[0], 11)
        s.write_line(b[2] + 8, y + 1.5, 540, *right)
        y += 27
    s.text(56, y + 14, "About the course", 13, underline=True)
    y = paragraph(s, 56, y + 38, 540, EN_TEXT, 9.5, "noto", lines=4)
    y += 14
    s.text(56, y, "Which course would you like to join, and why?", 10.5)
    for i in range(3):
        y += 24
        s.write_line(56, y, 540, "Which course would you like to join, and why?" if i == 0 else "")
    y += 34
    b = s.text(56, y, "I sail since", 10.5)
    s.write_line(b[2] + 5, y + 1.5, b[2] + 65, "I sail since")
    s.text(b[2] + 71, y, "years and hold a licence of grade", 10.5)
    x = s.words[-1]["bbox"][2]
    s.write_line(x + 6, y + 1.5, 420, "of grade")
    s.text(426, y, "today .", 10.5)
    y += 96
    s.write_line(70, y, 240, "Signature", "signature")
    s.text(155, y + 13, "Signature", 9.5, anchor="middle")
    s.write_line(355, y, 525, "Date", "date")
    s.text(440, y + 13, "Date", 9.5, anchor="middle")
    s.rule(56, 792, 540, 792, 0.6)
    s.text(297, 806, "Page 1 of 1", 8, anchor="middle")


def ar_lines(s):
    """Arabic: labels at the right of their lines, two to a row in places."""
    logo(s, 505, 60)
    s.text(474, 56, "نادي المرفأ للإبحار", 16, "amiri-bold")
    s.text(474, 74, "الرصيف الشمالي ، البوابة الرابعة", 10, "amiri")
    s.rule(56, 92, 540, 92, 1.6)
    s.text(297, 126, "استمارة تسجيل في دورة", 19, "amiri-bold", anchor="middle", underline=True)
    y = 164
    for label in ["الاسم الكامل:", "العنوان:", "البريد الإلكتروني:"]:
        b = s.text(540, y, label, 13, "amiri")
        s.write_line(56, y + 2, b[0] - 8, label)
        y += 28
    for right, left in [
        (("رقم الجوال:", "text"), ("تاريخ الميلاد:", "date")),
        (("المدينة:", "text"), ("الرمز البريدي:", "text")),
        (("الجنسية:", "text"), ("رقم الهوية:", "text")),
    ]:
        b = s.text(540, y, right[0], 13, "amiri")
        s.write_line(312, y + 2, b[0] - 8, *right)
        b = s.text(296, y, left[0], 13, "amiri")
        s.write_line(56, y + 2, b[0] - 8, *left)
        y += 28
    s.text(540, y + 16, "عن الدورة", 15, "amiri-bold", underline=True)
    y = paragraph(s, 56, y + 42, 540, AR_TEXT, 12, "amiri", lines=4)
    y += 16
    s.text(540, y, "ما الدورة التي ترغب في الالتحاق بها ؟ ولماذا ؟", 12.5, "amiri")
    for i in range(3):
        y += 25
        s.write_line(56, y, 540, "ما الدورة التي ترغب في الالتحاق بها" if i == 0 else "")
    y += 60
    b = s.text(540, y, "التوقيع:", 13, "amiri")
    s.write_line(330, y + 2, b[0] - 8, "التوقيع:", "signature")
    b = s.text(280, y, "التاريخ:", 13, "amiri")
    s.write_line(56, y + 2, b[0] - 8, "التاريخ:", "date")
    s.rule(56, 792, 540, 792, 0.6)
    s.text(297, 807, "صفحة 1 من 1", 9, "amiri", anchor="middle")


def en_boxes(s):
    """English: boxes under their labels, tick boxes, circles, a large notes box."""
    s.frame(56, 44, 540, 84, 1.0, fill=228)
    s.text(297, 69, "Equipment request", 17, anchor="middle")
    y = 104
    for row in [
        [("First name", 56, 290), ("Family name", 306, 540)],
        [("Department", 56, 290), ("Staff number", 306, 540)],
        [("Item", 56, 400), ("Quantity", 416, 540)],
    ]:
        for label, x0, x1 in row:
            s.text(x0, y, label, 9.5)
            s.write_box(x0, y + 5, x1, y + 27, label)
        y += 44
    y += 8
    s.text(56, y, "Needed for", 11)
    x = 150
    for label in ["Training", "Race", "Repair", "Other"]:
        s.tick(x, y - 9.5, 10.5, label)
        b = s.text(x + 16, y, label, 10.5)
        x = b[2] + 26
    y += 26
    s.text(56, y, "Return by", 11)
    x = 150
    for label in ["One week", "One month", "End of season"]:
        s.option(x + 5.5, y - 4, 5.2, label)
        b = s.text(x + 16, y, label, 10.5)
        x = b[2] + 26
    y += 34
    for label in [
        "I have read the rules of the equipment store",
        "I pay for what is lost or broken",
        "I want a message when the item is ready",
    ]:
        s.tick(56, y - 9, 10, label)
        s.text(74, y, label, 10.5)
        y += 21
    y += 12
    s.text(56, y, "Notes", 9.5)
    s.write_box(56, y + 6, 540, y + 106, "Notes")
    y += 132
    y = paragraph(s, 56, y, 540, EN_TEXT[20:], 9, "noto", lines=3)
    y += 20
    s.text(56, y, "Signature", 9.5)
    s.write_box(56, y + 6, 280, y + 46, "Signature", "signature")
    s.text(316, y, "Date", 9.5)
    s.write_box(316, y + 6, 540, y + 46, "Date", "date")


def ar_table(s):
    """Arabic: a table of label and blank cells, and one of empty rows under its headings."""
    s.text(297, 66, "نموذج طلب صيانة", 20, "cairo", anchor="middle")
    s.text(540, 92, "تعبأ الحقول التالية بخط واضح", 10.5, "cairo")
    xs = [56, 206, 298, 448, 540]
    rows = [
        ("اسم مقدم الطلب", "الإدارة"),
        ("رقم الموظف", "رقم الجوال"),
        ("المبنى", "الدور"),
        ("تاريخ الطلب", "رقم الغرفة"),
    ]
    y0, h = 104, 27
    for i, (right, left) in enumerate(rows):
        y = y0 + i * h
        for x0, x1, label in [(xs[3], xs[4], right), (xs[1], xs[2], left)]:
            s.draw.rectangle([v * s.k for v in (x0, y, x1, y + h)], fill=226)
            s.text((x0 + x1) / 2, y + 17.5, label, 10, "cairo", anchor="middle")
        s.blank("cell", [xs[2], y, xs[3], y + h], right, "date" if "تاريخ" in right else "text")
        s.blank("cell", [xs[0], y, xs[1], y + h], left)
    for i in range(len(rows) + 1):
        s.rule(xs[0], y0 + i * h, xs[4], y0 + i * h, 0.7)
    for x in xs:
        s.rule(x, y0, x, y0 + len(rows) * h, 0.7)

    y = y0 + len(rows) * h + 34
    s.text(540, y, "الأعمال المطلوبة", 13, "cairo")
    y0 = y + 12
    xs = [56, 126, 206, 306, 500, 540]
    heads = ["ملاحظات", "الكمية", "الموقع", "وصف العمل", "م"]
    h = 25
    s.draw.rectangle([v * s.k for v in (xs[0], y0, xs[5], y0 + h)], fill=214)
    for c, head in enumerate(heads):
        s.text((xs[c] + xs[c + 1]) / 2, y0 + 16.5, head, 10, "cairo", anchor="middle")
    for r in range(1, 6):
        y = y0 + r * h
        s.text((xs[4] + xs[5]) / 2, y + 16.5, str(r), 10, "cairo", anchor="middle")
        for c in range(4):
            s.blank("cell", [xs[c], y, xs[c + 1], y + h], heads[c])
    for i in range(7):
        s.rule(xs[0], y0 + i * h, xs[5], y0 + i * h, 0.7)
    for x in xs:
        s.rule(x, y0, x, y0 + 6 * h, 0.7)

    y = y0 + 6 * h + 34
    b = s.text(540, y, "الأولوية:", 11, "cairo")
    x = b[0] - 24
    for label in ["عاجلة", "عادية", "منخفضة"]:
        s.tick(x - 10, y - 9, 10, label)
        b = s.text(x - 16, y, label, 11, "cairo")
        x = b[0] - 26
    y = paragraph(s, 56, y + 34, 540, AR_TEXT, 10.5, "cairo", leading=1.7, lines=3)
    y += 22
    xs = [56, 218, 379, 540]
    for c, label in enumerate(["مدير الإدارة", "المشرف", "مقدم الطلب"]):
        s.draw.rectangle([v * s.k for v in (xs[c], y, xs[c + 1], y + 22)], fill=226)
        s.text((xs[c] + xs[c + 1]) / 2, y + 15, label, 10, "cairo", anchor="middle")
        s.blank("cell", [xs[c], y + 22, xs[c + 1], y + 72], label)
    for v in (y, y + 22, y + 72):
        s.rule(xs[0], v, xs[3], v, 0.7)
    for x in xs:
        s.rule(x, y, x, y + 72, 0.7)


def ar_dots(s):
    """Arabic: dotted and dashed leaders, at the end of a label and inside sentences."""
    s.text(297, 70, "إقرار استلام عهدة", 20, "naskh", anchor="middle")
    s.text(540, 104, "الرقم:", 12, "naskh")
    s.write_line(420, 105, s.words[-1]["bbox"][0] - 6, "الرقم:", how="dots", step=2.6, size=0.9)
    b = s.text(200, 104, "التاريخ:", 12, "naskh")
    s.write_line(56, 105, b[0] - 6, "التاريخ:", "date", how="dots", step=2.6, size=0.9)
    y = 150
    b = s.text(540, y, "أقر أنا", 13, "naskh")
    s.write_line(250, y + 1, b[0] - 5, "أقر أنا", how="dots", step=3.0, size=1.0)
    b = s.text(244, y, "وأعمل بوظيفة", 13, "naskh")
    s.write_line(56, y + 1, b[0] - 5, "وأعمل بوظيفة", how="dots", step=3.0, size=1.0)
    y += 30
    b = s.text(540, y, "في إدارة", 13, "naskh")
    s.write_line(330, y + 1, b[0] - 5, "في إدارة", how="dots", step=3.0, size=1.0)
    b = s.text(324, y, "بأنني استلمت الأجهزة المذكورة أدناه بحالة سليمة .", 13, "naskh")
    y += 40
    for label in ["نوع الجهاز:", "الرقم التسلسلي:", "الملحقات:"]:
        b = s.text(540, y, label, 13, "naskh")
        s.write_line(56, y + 1, b[0] - 6, label, how="dots", step=4.2, size=1.1)
        y += 29
    y = paragraph(s, 56, y + 10, 540, AR_TEXT, 12, "naskh", leading=1.6, lines=5)
    y += 22
    for label in ["اسم المستلم:", "رقم الموظف:"]:
        b = s.text(540, y, label, 13, "naskh")
        s.write_line(260, y + 1.5, b[0] - 6, label, how="dashes", on=4.5, off=2.4)
        y += 29
    y += 36
    b = s.text(540, y, "التوقيع:", 13, "naskh")
    s.write_line(340, y + 1, b[0] - 6, "التوقيع:", "signature", how="dots", step=3.2, size=1.0)
    b = s.text(260, y, "الختم:", 13, "naskh")
    s.write_line(80, y + 1, b[0] - 6, "الختم:", how="dots", step=3.2, size=1.0)


def en_comb(s):
    """English: rows of letter boxes, joined, apart and with short dividers; dates in three parts."""
    s.text(56, 70, "Visitor pass", 20)
    s.text(56, 90, "One letter in each box , capital letters only", 9.5)
    y = 112
    s.text(56, y + 14, "Family name", 10.5)
    s.comb(150, y, 20, 17.5, 20, "Family name")
    y += 34
    s.text(56, y + 14, "First name", 10.5)
    s.comb(150, y, 20, 17.5, 20, "First name")
    y += 34
    s.text(56, y + 14, "Pass number", 10.5)
    s.comb(150, y, 10, 16, 18, "Pass number", gap=3.5)
    y += 34
    s.text(56, y + 14, "Phone", 10.5)
    s.comb(150, y, 12, 18, 20, "Phone", dividers=0.4)
    y += 44
    s.text(56, y + 14, "Date of visit", 10.5)
    s.comb(150, y, 8, 17.5, 20, "Date of visit", kind="date")
    y += 46
    s.text(56, y, "Date of birth", 10.5)
    x = 150
    for i, n in enumerate([28, 28, 50]):
        s.rule(x, y + 1.5, x + n, y + 1.5, 0.6)
        x += n
        if i < 2:
            s.text(x + 3, y, "/", 11)
            x += 10
    s.blank("line", [150, y - 14.5, x, y + 1.5], "Date of birth", "date")
    y += 34
    s.text(56, y, "Reason for the visit", 10.5)
    for i, label in enumerate(["Meeting", "Delivery", "Interview", "Repair"]):
        s.tick(170 + 92 * i, y - 9, 10, label)
        s.text(185 + 92 * i, y, label, 10.5)
    y += 34
    s.text(56, y, "Car", 10.5)
    s.write_box(150, y - 14, 330, y + 7, "Car")
    y += 40
    y = paragraph(s, 56, y, 540, EN_TEXT, 9.5, "noto", lines=6)
    y += 60
    b = s.text(56, y, "Signed:", 10.5)
    s.write_line(b[2] + 6, y + 1.5, 300, "Signed", "signature")


def bi_form(s):
    """Both languages: the English label at the left of a cell, the Arabic one at its right."""
    logo(s, 297, 58, 22)
    s.text(56, 52, "Harbour Sailing Club", 12)
    s.text(56, 68, "Membership", 9)
    s.text(540, 52, "نادي المرفأ للإبحار", 14, "amiri-bold")
    s.text(540, 70, "العضوية", 11, "amiri")
    s.draw.rectangle([v * s.k for v in (56, 96, 540, 116)], fill=40)
    s.text(64, 110, "Member", 10.5, ink=255)
    s.text(532, 111, "العضو", 12, "amiri-bold", ink=255)
    rows = [
        ("Name", "الاسم", "text"),
        ("Nationality", "الجنسية", "text"),
        ("ID number", "رقم الهوية", "comb"),
        ("Date of birth", "تاريخ الميلاد", "date"),
        ("Mobile", "الجوال", "text"),
        ("Email", "البريد الإلكتروني", "text"),
    ]
    xs = [56, 158, 438, 540]
    y0, h = 116, 26
    for i, (en, ar, kind) in enumerate(rows):
        y = y0 + i * h
        s.text(62, y + 17, en, 9.5)
        s.text(534, y + 18, ar, 12, "amiri")
        if kind == "comb":
            s.comb(208, y + 4, 10, 17, 18, en, also=ar)
        else:
            s.blank("cell", [xs[1], y, xs[2], y + h], en, kind, also=ar)
    for i in range(len(rows) + 1):
        s.rule(xs[0], y0 + i * h, xs[3], y0 + i * h, 1.0)
    for x in xs:
        s.rule(x, y0, x, y0 + len(rows) * h, 1.0)
    y = y0 + len(rows) * h + 26
    s.text(56, y, "Membership for", 10)
    s.text(540, y, "مدة العضوية", 12, "amiri")
    x = 158
    for en in ["One month", "Six months", "One year"]:
        s.tick(x, y - 9.5, 11, en, 0.9)
        b = s.text(x + 16, y, en, 10)
        x = b[2] + 24
    y += 30
    s.draw.rectangle([v * s.k for v in (56, y, 540, y + 20)], fill=40)
    s.text(64, y + 14, "In case of emergency", 10.5, ink=255)
    s.text(532, y + 15, "للطوارئ", 12, "amiri-bold", ink=255)
    y += 20
    rows = [("Contact name", "اسم جهة الاتصال"), ("Contact mobile", "رقم الجوال")]
    for i, (en, ar) in enumerate(rows):
        s.text(62, y + i * h + 17, en, 9.5)
        s.text(534, y + i * h + 18, ar, 12, "amiri")
        s.blank("cell", [xs[1], y + i * h, xs[2], y + i * h + h], en, also=ar)
    for i in range(3):
        s.rule(xs[0], y + i * h, xs[3], y + i * h, 1.0)
    for x in xs:
        s.rule(x, y, x, y + 2 * h, 1.0)
    y += 2 * h + 28
    y1 = paragraph(s, 56, y, 288, EN_TEXT, 8.5, "noto", lines=7)
    paragraph(s, 306, y, 540, AR_TEXT, 10.5, "amiri", leading=1.35, lines=6)
    y = y1 + 52
    s.write_line(56, y, 256, "Signature / التوقيع", "signature")
    s.text(156, y + 13, "Signature / التوقيع", 9, "naskh", anchor="middle", dir="ltr")
    s.write_line(340, y, 540, "Date / التاريخ", "date")
    s.text(440, y + 13, "Date / التاريخ", 9, "naskh", anchor="middle", dir="ltr")


def photo(s, x0, y0, x1, y1, seed=3):
    """A made-up photograph: a sky, hills, a sun and grain."""
    k = 150 / 72
    w, h = round((x1 - x0) * k), round((y1 - y0) * k)
    rng = random.Random(seed)
    im = Image.new("L", (w, h))
    px = im.load()
    hills = [(rng.uniform(0.35, 0.8), rng.uniform(1, 4), rng.uniform(0, 6), rng.randrange(60, 130)) for _ in range(4)]
    hills.sort()
    for x in range(w):
        for y in range(h):
            v = 215 - 70 * y / h
            if (x - 0.75 * w) ** 2 + (y - 0.22 * h) ** 2 < (0.09 * h) ** 2:
                v = 250
            for base, waves, phase, shade in hills:
                if y / h > base + 0.07 * math.sin(waves * x / w * 3 + phase):
                    v = shade + 25 * math.sin(x * 0.21 + y * 0.13 + phase)
            px[x, y] = max(0, min(255, int(v + rng.gauss(0, 9))))
    im = im.resize((round((x1 - x0) * s.k), round((y1 - y0) * s.k)), Image.BICUBIC)
    s.image.paste(im, (round(x0 * s.k), round(y0 * s.k)))


def printed(s):
    """No form: printed text, an underlined heading, a table of figures, a photograph."""
    s.text(56, 62, "Harbour report", 20)
    s.rule(56, 72, 540, 72, 1.2)
    s.text(56, 98, "The season in short", 13, underline=True)
    y = paragraph(s, 56, 118, 540, EN_TEXT, 10, "noto", lines=6)
    y += 12
    s.text(56, y, "Visitors by month", 11)
    y0 = y + 10
    xs = [56, 146, 226, 306, 386, 466, 540]
    table = [
        ["Month", "Boats", "Guests", "Nights", "Meals", "Total"],
        ["January", "12", "48", "96", "210", "1,204"],
        ["February", "15", "61", "118", "264", "1,530"],
        ["March", "22", "90", "", "402", "2,218"],
        ["April", "31", "133", "240", "555", "3,094"],
        ["May", "38", "170", "322", "", "4,007"],
        ["Total", "118", "502", "776", "1,431", "12,053"],
    ]
    h = 19
    for r, row in enumerate(table):
        for c, value in enumerate(row):
            if value:
                if c == 0:
                    s.text(xs[0] + 5, y0 + r * h + 13, value, 9.5)
                else:
                    s.text(xs[c + 1] - 6, y0 + r * h + 13, value, 9.5, anchor="right")
    for i in range(len(table) + 1):
        s.rule(xs[0], y0 + i * h, xs[-1], y0 + i * h, 0.6)
    for x in xs:
        s.rule(x, y0, x, y0 + len(table) * h, 0.6)
    y = y0 + len(table) * h + 22
    photo(s, 56, y, 290, y + 160)
    s.text(56, y + 172, "The north quay in spring", 8.5)
    paragraph(s, 306, y + 8, 540, AR_TEXT, 12, "amiri", leading=1.6, lines=8)
    y += 200
    s.text(540, y, "أخبار المرفأ", 16, "amiri-bold", underline=True)
    y = paragraph(s, 56, y + 24, 540, AR_TEXT, 12, "amiri", leading=1.6, first=5, lines=5)
    s.text(56, y + 8, "What comes next", 12)
    y += 26
    for item in ["New lamps on the south pier", "Two more moorings for guests", "A course for children in June"]:
        s.draw.ellipse([v * s.k for v in (60, y - 5.5, 63.4, y - 2.1)], fill=0)
        s.text(72, y, item, 10)
        y += 16
    s.rule(56, 792, 540, 792, 0.6)
    s.text(297, 806, "7", 8.5, anchor="middle")


def scanned_part(s):
    """The lower half of `mixed`: what somebody scanned and put on a typed page."""
    s.text(12, 26, "To be filled in by hand", 13)
    y = 56
    for label in ["Guest name:", "Room:"]:
        b = s.text(12, y, label, 11)
        s.write_line(b[2] + 8, y + 1.5, 470, label)
        y += 28
    s.text(12, y, "Breakfast", 11)
    for i, label in enumerate(["Yes", "No"]):
        s.tick(100 + 70 * i, y - 9.5, 10.5, label)
        s.text(116 + 70 * i, y, label, 10.5)
    y += 24
    s.text(12, y, "Remarks", 9.5)
    s.write_box(12, y + 6, 470, y + 70, "Remarks")
    y += 112
    s.write_line(12, y, 190, "Signature", "signature")
    s.text(101, y + 13, "Signature", 9.5, anchor="middle")


# --------------------------------------------------------------- held-out set
#
# Drawn after the detector was written, to see what it does with pages it was
# not made for.


def pen(s, x, y, w, h, seed, width=1.2, ink=30):
    """Writing by hand, or a signature: a line that loops along from x to x + w,
    standing on y and h high."""
    rng = random.Random(seed)
    k = s.k
    waves = [(rng.uniform(0.25, 0.5) * h, rng.uniform(5, 9), rng.uniform(0, 6)) for _ in range(3)]
    n = max(40, int(w * 2.5))
    points = []
    for i in range(n + 1):
        t = i / n
        a = w / 12 * 2 * math.pi * t
        px = x + w * t + 0.16 * h * math.sin(a + waves[0][2]) * 1.6
        py = y - h * 0.42 - sum(d * math.sin(a * f / 6 + p) for d, f, p in waves) * 0.42
        points.append((px * k, min(py, y + 0.25 * h) * k))
    s.draw.line(points, fill=ink, width=round(width * k), joint="curve")


def round_box(s, x0, y0, x1, y1, r=5, width=0.6, ink=0, fill=None):
    s.draw.rounded_rectangle(
        [v * s.k for v in (x0, y0, x1, y1)], radius=r * s.k, outline=ink, width=max(1, round(width * s.k)), fill=fill
    )


def stamp(s, cx, cy, r, text, font="cairo", ink=70):
    """A round stamp with a word across it."""
    s.ring(cx, cy, r, 1.6, ink)
    s.ring(cx, cy, r * 0.78, 0.8, ink)
    s.text(cx, cy + 3, text, r * 0.42, font, anchor="middle", ink=ink)


def h_en_cells(s):
    """English: a sheet of cells with their labels small at the top inside them, and room under."""
    s.text(36, 48, "Form 27-C", 9, "inter")
    s.text(306, 52, "Application for a mooring", 16, "inter", anchor="middle")
    s.text(576, 48, "Season 14", 9, "inter", anchor="right")
    s.rule(36, 62, 576, 62, 1.4)
    rows = [
        [("1 First name and middle initial", 36, 246), ("Last name", 246, 456), ("2 Member number", 456, 576)],
        [("Home address ( number and street )", 36, 456), ("Flat number", 456, 576)],
        [("City , town or village", 36, 306), ("Region", 306, 396), ("Post code", 396, 476), ("Country", 476, 576)],
        [("3 Name of the boat", 36, 246), ("Length", 246, 326), ("Year built", 326, 406), ("Home port", 406, 576)],
    ]
    y, h = 74, 31
    for row in rows:
        for label, x0, x1 in row:
            s.text(x0 + 3, y + 8, label, 6.5, "inter")
            s.blank("caption", [x0, y + 10, x1, y + h], label.lstrip("123 "))
            s.rule(x0, y, x0, y + h, 0.5)
        s.rule(576, y, 576, y + h, 0.5)
        s.rule(36, y, 576, y, 0.5)
        y += h
    s.rule(36, y, 576, y, 1.2)
    y += 20
    s.text(36, y, "4", 9, "inter")
    s.text(52, y, "How long will the boat stay ? Tick one box only .", 9, "inter")
    y += 16
    for label in ["One week or less", "The whole season", "All year , with a winter berth"]:
        s.tick(54, y - 7.5, 8, label, 0.5)
        s.text(70, y, label, 9, "inter")
        y += 15
    y += 8
    s.text(36, y, "5", 9, "inter")
    s.text(52, y, "Crew", 9, "inter")
    y += 8
    xs = [52, 232, 332, 432, 576]
    heads = ["( a ) Name", "( b ) Born", "( c ) Licence", "( d ) Telephone"]
    for c, head in enumerate(heads):
        s.text(xs[c] + 3, y + 11, head, 7.5, "inter")
    for r in range(1, 5):
        for c in range(4):
            s.blank("cell", [xs[c], y + 16 * r, xs[c + 1], y + 16 * (r + 1)], heads[c].split(") ")[1])
    for i in range(6):
        s.rule(52, y + 16 * i, 576, y + 16 * i, 0.4)
    for x in xs:
        s.rule(x, y, x, y + 80, 0.4)
    y += 104
    for label, box in [("6 Fee for the season", "7 Winter berth"), ("8 Late fee", "9 Total to pay")]:
        s.text(36, y + 10, label, 9, "inter")
        s.write_box(196, y - 2, 296, y + 14, label.lstrip("68 "), width=0.5)
        s.text(316, y + 10, box, 9, "inter")
        s.write_box(476, y - 2, 576, y + 14, box.lstrip("79 "), width=0.5)
        y += 24
    y += 12
    y = paragraph(s, 36, y, 576, EN_TEXT, 7.5, "inter", lines=5)
    y += 10
    s.rule(36, y, 576, y, 1.2)
    s.text(36, y + 18, "Sign", 13, "inter")
    s.text(36, y + 32, "here", 13, "inter")
    s.text(84, y + 10, "Your signature", 6.5, "inter")
    s.blank("caption", [80, y + 12, 366, y + 42], "Your signature", "signature")
    s.text(370, y + 10, "Date", 6.5, "inter")
    s.blank("caption", [366, y + 12, 446, y + 42], "Date", "date")
    s.text(450, y + 10, "Your occupation", 6.5, "inter")
    s.blank("caption", [446, y + 12, 576, y + 42], "Your occupation")
    for x in (80, 366, 446):
        s.rule(x, y, x, y + 42, 0.5)
    s.rule(36, y + 42, 576, y + 42, 1.2)
    s.text(576, 772, "Page 1", 7, "inter", anchor="right")


def h_ar_letter_form(s):
    """Arabic: typed full stops as lines, a date with slashes only, a hairline box for the title."""
    f = "tajawal"
    s.text(539, 60, "بلدية الميناء الجديد", 13, f)
    s.text(539, 78, "إدارة الأرصفة والمراسي", 11, f)
    logo(s, 297, 66, 24)
    for i, label in enumerate(["الرقم :", "التاريخ :", "المرفقات :"]):
        y = 54 + 19 * i
        b = s.text(186, y, label, 10.5, f)
        if i == 1:
            # Two slashes and the century's end, on bare paper.
            s.text(66, y, "هـ", 10.5, f, anchor="left")
            for x in (90, 114):
                s.marks(x, y, "/", 10.5, f)
            s.blank("line", [80, y - 12, b[0] - 3, y + 1], label, "hijri")
        else:
            n = int((b[0] - 5 - 62) / (face(f, 10.5).getlength(".") / s.k))
            end = s.marks(62, y, "." * n, 10.5, f)
            s.blank("dots", [62, y - 13, end, y], label)
    round_box(s, 190, 108, 405, 136, 8, 0.3)
    s.text(297, 128, "طلب نقل ملكية قارب", 15, f, anchor="middle")
    y = 172
    b = s.text(539, y, "سعادة مدير إدارة الأرصفة", 12.5, f)
    s.text(100, y, "المحترم", 12.5, f, anchor="left")
    y += 26
    s.text(539, y, "السلام عليكم ورحمة الله وبركاته ، وبعد :", 12.5, f)
    y += 28
    for row in [["أتقدم أنا", "وأحمل هوية رقم"], ["بطلب نقل ملكية القارب المسمى", "والمسجل برقم"], ["من مالكه السابق", "إلى ملكيتي"]]:
        x = 539
        for j, label in enumerate(row):
            b = s.text(x, y, label, 12.5, f)
            stop = 300 if j == 0 else 56
            if b[0] - stop < 40:
                stop = b[0] - 90
            n = int((b[0] - 6 - stop) / (face(f, 12.5).getlength(".") / s.k))
            start = b[0] - 6 - n * face(f, 12.5).getlength(".") / s.k
            s.marks(start, y, "." * n, 12.5, f)
            s.blank("dots", [start, y - 14, b[0] - 6, y], label)
            x = start - 6
        y += 27
    y += 6
    y = paragraph(s, 56, y, 539, AR_TEXT, 12, f, leading=1.75, lines=4)
    y += 10
    s.text(539, y, "المستندات المرفقة :", 12.5, f)
    y += 24
    for label in ["صورة الهوية", "رخصة القارب", "عقد البيع", "مخالصة الرسوم"]:
        s.tick(525, y - 10.5, 13, label, 0.35)
        s.text(516, y, label, 12, f)
        y += 22
    y += 20
    for label, kind in [("الاسم :", "text"), ("التوقيع :", "signature"), ("رقم الجوال :", "text")]:
        b = s.text(270, y, label, 12.5, f)
        dot = face(f, 12.5).getlength(".") / s.k
        n = int((b[0] - 6 - 60) / dot)
        s.marks(60, y, "." * n, 12.5, f)
        s.blank("dots", [60, y - 14, 60 + n * dot, y], label, kind)
        y += 27
    s.rule(56, 790, 539, 790, 0.3)
    s.text(297, 806, "الميناء الجديد - الطريق الساحلي - مبنى رقم 12", 9, f, anchor="middle")


def h_en_agreement(s):
    """English: a page of a contract, its blanks typed as underscores inside the text, and signature blocks."""
    f = "scheherazade"
    s.text(306, 74, "BERTH SHARING AGREEMENT", 17, f, anchor="middle")
    y = 112

    def typed(x, y, n, label, kind="text"):
        end = s.marks(x, y, "_" * n, 13, f)
        s.blank("line", [x, y - 14, end, y + 2], label, kind)
        return end

    x = s.text(72, y, "This agreement is made on", 13, f)[2]
    x = typed(x + 4, y, 16, "is made on", "date")
    x = s.text(x + 4, y, "between", 13, f)[2]
    typed(x + 4, y, 26, "between")
    y += 25
    x = s.text(72, y, "of", 13, f)[2]
    x = typed(x + 4, y, 34, "of")
    s.text(x + 4, y, "( the first member ) and", 13, f)
    y += 25
    x = typed(72, y, 30, "")
    s.text(x + 4, y, "( the second member ) .", 13, f)
    y += 34
    for n, title in enumerate(["The berth", "Costs", "Leaving"]):
        s.text(72, y, f"{n + 1} .", 13, f)
        s.text(92, y, title, 13, f, underline=True)
        y = paragraph(s, 92, y + 20, 540, EN_TEXT[n * 9 :] + EN_TEXT[: n * 9], 12.5, f, leading=1.5, lines=4) + 8
    x = s.text(92, y, "The share of the first member is", 12.5, f)[2]
    x = typed(x + 4, y, 7, "The share of the first member is")
    s.text(x + 4, y, "of every hundred .", 12.5, f)
    y += 44
    for col, head in [(72, "FIRST MEMBER"), (320, "SECOND MEMBER")]:
        s.text(col, y, head, 12, f)
        for i, (label, kind) in enumerate([("By :", "text"), ("Name :", "text"), ("Title :", "text"), ("Date :", "date")]):
            row = y + 30 + 27 * i
            b = s.text(col, row, label, 12.5, f)
            typed(max(b[2] + 4, col + 40), row, 26, label, kind)
    s.text(306, 752, "2", 11, f, anchor="middle")
    x = s.text(440, 752, "Initials", 11, f)[2]
    end = s.marks(x + 4, 752, "_" * 8, 13, f)
    s.blank("line", [x + 4, 738, end, 754], "Initials")


def h_ar_schedule(s):
    """Arabic, a sheet on its side: a wide table with a heavy frame, thin lines, joined cells, white on dark."""
    f = "vazirmatn"
    w = s.size[0]
    s.text(w / 2, 48, "جدول حجز القاعات للموسم", 17, f, anchor="middle")
    b = s.text(w - 48, 76, "اسم الجهة :", 11, f)
    s.write_line(w - 380, 77.5, b[0] - 6, "اسم الجهة", width=0.25)
    b = s.text(w - 400, 76, "المسؤول :", 11, f)
    s.write_line(240, 77.5, b[0] - 6, "المسؤول", width=0.25)
    b = s.text(226, 76, "الجوال :", 11, f)
    s.write_line(48, 77.5, b[0] - 6, "الجوال", width=0.25)
    xs = [48, 178, 258, 338, 478, 618, 738, w - 48]
    heads = ["ملاحظات", "إلى", "من", "القاعة", "الغرض", "التاريخ", "اليوم"]
    y0, h = 96, 24
    s.draw.rectangle([v * s.k for v in (48, y0, w - 48, y0 + 2 * h)], fill=60)
    # The two hours share one heading over them.
    s.text((xs[1] + xs[3]) / 2, y0 + 16, "الوقت", 11, f, anchor="middle", ink=255)
    for c, head in enumerate(heads):
        s.text((xs[c] + xs[c + 1]) / 2, y0 + (h + 16 if c in (1, 2) else h + 5), head, 11, f, anchor="middle", ink=255)
    s.rule(xs[1], y0 + h, xs[3], y0 + h, 0.5, ink=255, breaks=False)
    for c, x in enumerate(xs[1:-1]):
        s.rule(x, y0 + (h if c == 1 else 0), x, y0 + 2 * h, 0.5, ink=255, breaks=False)
    days = ["السبت", "الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس"]
    top = y0 + 2 * h
    rows, rh = 12, 27
    for r in range(rows):
        y = top + r * rh
        if r % 2 == 0:
            s.text((xs[6] + xs[7]) / 2, y + rh + 4, days[r // 2], 11, f, anchor="middle")
        for c in range(6):
            s.blank("cell", [xs[c], y, xs[c + 1], y + rh], heads[c], "date" if c == 5 else "text")
    for r in range(1, rows):
        s.rule(xs[0], top + r * rh, xs[7] if r % 2 == 0 else xs[6], top + r * rh, 0.25)
    for x in xs[1:-1]:
        s.rule(x, top, x, top + rows * rh, 0.25)
    bottom = top + rows * rh
    s.frame(48, y0, w - 48, bottom, 1.7)
    s.text(w - 48, bottom + 22, "ترسل الجداول قبل بداية الموسم بأسبوعين ، ولا تقبل الجداول الناقصة .", 10, f)
    b = s.text(300, bottom + 40, "اعتماد المدير :", 11, f)
    s.write_line(48, bottom + 41.5, b[0] - 6, "اعتماد المدير", "signature", width=0.25)


def h_bi_membership(s):
    """Two languages, grey rounded boxes under their labels, letter boxes in groups, large circles."""
    f = "plex"
    s.draw.rectangle([v * s.k for v in (0, 0, s.size[0], 54)], fill=70)
    s.text(40, 34, "Library card", 16, f, ink=255)
    s.text(s.size[0] - 40, 34, "بطاقة المكتبة", 16, f, ink=255)
    y = 80
    right = s.size[0] - 40
    for en, ar, kind in [("Full name", "الاسم الكامل", "text"), ("Address", "العنوان", "text")]:
        s.text(40, y, en, 9, f, ink=60)
        s.text(right, y, ar, 9.5, f, ink=60)
        round_box(s, 40, y + 6, right, y + 30, 5, 0.8, 130)
        s.blank("box", [40, y + 6, right, y + 30], en, kind, also=ar)
        y += 46
    half = (right + 40) / 2
    for (en, ar, kind), (x0, x1) in zip(
        [("Date of birth", "تاريخ الميلاد", "date"), ("Email", "البريد الإلكتروني", "text")], [(40, half - 8), (half + 8, right)]
    ):
        s.text(x0, y, en, 9, f, ink=60)
        s.text(x1, y, ar, 9.5, f, ink=60)
        round_box(s, x0, y + 6, x1, y + 30, 5, 0.8, 130)
        s.blank("box", [x0, y + 6, x1, y + 30], en, kind, also=ar)
    y += 50
    s.text(40, y, "Mobile", 9, f, ink=60)
    s.text(right, y, "رقم الجوال", 9.5, f, ink=60)
    x = 40
    for n in (3, 3, 4):
        s.comb(x, y + 8, n, 19, 23, "Mobile", 0.8, also="رقم الجوال")
        x += n * 19
        if n == 3:
            s.rule(x + 4, y + 19.5, x + 10, y + 19.5, 1.0)
            x += 14
    y += 54
    s.text(40, y, "Which books do you read most ?", 10.5, f)
    s.text(right, y, "ما الكتب التي تقرؤها أكثر ؟", 10.5, f)
    y += 24
    for row in [[("Novels", "روايات"), ("History", "تاريخ")], [("Science", "علوم"), ("Children", "أطفال")]]:
        for (en, ar), x in zip(row, (50, half + 18)):
            s.option(x, y - 4, 7, en, 1.0)
            s.blanks[-1]["also"] = ar
            b = s.text(x + 14, y, en, 10, f)
            s.text(b[2] + 10, y, ar, 10, f, anchor="left")
        y += 26
    y += 8
    s.text(40, y, "Anything else", 9, f, ink=60)
    s.text(right, y, "ملاحظات أخرى", 9.5, f, ink=60)
    round_box(s, 40, y + 6, right, y + 76, 5, 0.8, 130)
    s.blank("box", [40, y + 6, right, y + 76], "Anything else", also="ملاحظات أخرى")
    y += 100
    y1 = paragraph(s, 40, y, half - 12, EN_TEXT, 8.5, f, leading=1.5, lines=5)
    paragraph(s, half + 12, y, right, AR_TEXT, 9, f, leading=1.6, lines=5)
    y = y1 + 22
    s.text(40, y, "Signature", 9, f, ink=60)
    s.text(half - 8, y, "التوقيع", 9.5, f, ink=60)
    round_box(s, 40, y + 6, half - 8, y + 56, 5, 0.8, 130)
    s.blank("box", [40, y + 6, half - 8, y + 56], "Signature", "signature", also="التوقيع")
    s.text(half + 8, y, "For the library only", 9, f, ink=60)
    s.draw.rectangle([v * s.k for v in (half + 8, y + 6, right, y + 56)], fill=205)
    s.text(half + 16, y + 24, "Card 118 , issued at desk 2", 9, f)


def h_en_survey(s):
    """English: questions with a small box or circle under each heading, tinted rows, lines for an answer."""
    f = "inter"
    s.text(50, 60, "How was your stay ?", 20, f)
    s.text(50, 80, "It takes two minutes , and nobody asks for your name .", 9, f)
    cols = [("Always", 360), ("Often", 415), ("Rarely", 470), ("Never", 525)]
    y = 110
    for head, x in cols:
        s.text(x, y, head, 8.5, f, anchor="middle")
    y += 10
    rows = ["The quay was clean", "Water and power worked", "The staff answered quickly", "The gate opened with my card", "I felt safe at night"]
    for i, q in enumerate(rows):
        if i % 2 == 0:
            s.draw.rectangle([v * s.k for v in (50, y, 550, y + 24)], fill=236)
        s.text(56, y + 15.5, q, 9.5, f)
        for head, x in cols:
            s.option(x, y + 12, 4.6, f"{q} {head}", 0.6)
        y += 24
    y += 26
    s.text(50, y, "What did you use ?", 10.5, f)
    y += 20
    for i, label in enumerate(["Laundry", "Showers", "Workshop", "Crane", "Fuel", "Shop"]):
        x = 56 + 170 * (i % 3)
        s.tick(x, y - 7, 7, label, 0.9)
        s.text(x + 13, y, label, 9.5, f)
        if i % 3 == 2:
            y += 19
    y += 18
    s.text(50, y, "What should we change first ?", 10.5, f)
    y += 6
    for i in range(4):
        y += 21
        s.write_line(50, y, 550, "What should we change first ?" if i == 0 else "", width=0.3)
    y += 34
    b = s.text(50, y, "Nights you stayed", 10.5, f)
    s.write_box(b[2] + 10, y - 14, b[2] + 60, y + 5, "Nights you stayed", width=1.2)
    b = s.text(b[2] + 90, y, "Boat", 10.5, f)
    s.write_box(b[2] + 10, y - 14, b[2] + 170, y + 5, "Boat", width=1.2)
    y += 40
    s.text(50, y, "Would you come back ?", 10.5, f)
    for i, label in enumerate(["Yes", "No", "Not sure"]):
        s.option(200 + 80 * i, y - 4, 5.5, label, 1.1)
        s.text(212 + 80 * i, y, label, 10, f)
    y += 44
    s.draw.rectangle([v * s.k for v in (50, y, 550, y + 44)], fill=40)
    s.text(300, y + 27, "Thank you . Leave this page at the desk .", 12, f, anchor="middle", ink=255)


def h_ar_small(s):
    """Arabic on a small sheet: the label over its line, hairlines, names under the lines to sign on."""
    f = "scheherazade"
    w = s.size[0]
    s.text(w / 2, 50, "تصريح خروج", 20, f, anchor="middle")
    s.rule(w / 2 - 50, 60, w / 2 + 50, 60, 0.5)
    y = 92
    for label in ["اسم الطالب", "الصف والفصل", "سبب الخروج"]:
        s.text(w - 36, y, label, 12, f)
        y += 26
        s.write_line(36, y, w - 36, label, width=0.3)
        y += 24
    for right, left in [("ساعة الخروج", "ساعة العودة")]:
        s.text(w - 36, y, right, 12, f)
        s.text(w / 2 - 14, y, left, 12, f)
        y += 26
        s.write_line(w / 2 + 14, y, w - 36, right, width=0.3)
        s.write_line(36, y, w / 2 - 14, left, width=0.3)
        y += 26
    for label in ["يخرج مع ولي أمره", "يخرج وحده"]:
        s.tick(w - 46, y - 9, 9, label, 0.5)
        s.text(w - 54, y, label, 12, f)
        y += 21
    y = paragraph(s, 36, y + 8, w - 36, AR_TEXT, 11, f, leading=1.5, lines=4)
    y += 40
    third = (w - 72 - 40) / 3
    for i, (label, kind) in enumerate([("ولي الأمر", "text"), ("المعلم", "text"), ("توقيع المدير", "signature")]):
        x1 = w - 36 - i * (third + 20)
        s.write_line(x1 - third, y, x1, label, kind, width=0.3)
        s.text(x1 - third / 2, y + 13, label, 11, f, anchor="middle")


def h_half_filled(s):
    """English: a form somebody has begun to fill in by hand and stamped. What is written on is no blank."""
    f = "noto"
    s.text(56, 64, "Lost and found", 19, f)
    s.rule(56, 74, 556, 74, 2.2)
    y = 108
    for i, label in enumerate(["Name", "Telephone", "Where it was lost", "Date"]):
        b = s.text(56, y, label, 11, f)
        if i in (0, 2):
            s.rule(b[2] + 8, y + 2, 540, y + 2, 0.8)
            pen(s, b[2] + 20, y, 130 + 40 * i, 12, 5 + i)
        else:
            s.write_line(b[2] + 8, y + 2, 540, label, "date" if label == "Date" else "text", width=0.8)
        y += 30
    s.text(56, y, "What was lost", 11, f)
    for i, label in enumerate(["Keys", "Bag", "Telephone", "Clothes"]):
        x = 160 + 95 * i
        if i == 1:
            s.frame(x, y - 10, x + 11, y + 1, 0.8)
            s.draw.line([(x + 2) * s.k, (y - 5) * s.k, (x + 5) * s.k, (y - 1) * s.k], fill=20, width=round(1.4 * s.k))
            s.draw.line([(x + 5) * s.k, (y - 1) * s.k, (x + 13) * s.k, (y - 13) * s.k], fill=20, width=round(1.4 * s.k))
        else:
            s.tick(x, y - 10, 11, label, 0.8)
        s.text(x + 17, y, label, 10.5, f)
    y += 22
    xs = [56, 196, 396, 556]
    heads = ["Item", "What it looks like", "Worth"]
    s.draw.rectangle([v * s.k for v in (56, y, 556, y + 22)], fill=222)
    for c, head in enumerate(heads):
        s.text(xs[c] + 6, y + 15, head, 10, f)
    for r in range(1, 5):
        for c in range(3):
            if r <= 2 and c < 3:
                pen(s, xs[c] + 10, y + 22 * r + 16, 60 + 25 * c * (c < 2), 11, r * 7 + c)
            else:
                s.blank("cell", [xs[c], y + 22 * r, xs[c + 1], y + 22 * (r + 1)], heads[c])
    for i in range(6):
        s.rule(56, y + 22 * i, 556, y + 22 * i, 0.8)
    for x in xs:
        s.rule(x, y, x, y + 110, 0.8)
    y += 140
    s.text(56, y, "More about it", 10, f)
    s.write_box(56, y + 6, 556, y + 66, "More about it", width=0.8)
    y += 90
    y = paragraph(s, 56, y, 556, EN_TEXT, 9.5, f, lines=4)
    y += 66
    s.rule(70, y, 250, y, 0.8)
    pen(s, 90, y + 4, 120, 34, 77, 1.5)
    s.text(160, y + 13, "Signature", 9.5, f, anchor="middle")
    s.write_line(360, y, 540, "Received by", width=0.8)
    s.text(450, y + 13, "Received by", 9.5, f, anchor="middle")
    stamp(s, 300, y + 30, 34, "تم الاستلام")


def h_invoice(s):
    """No form: a printed bill with its figures filled in, a barcode and a signature."""
    f = "inter"
    logo(s, 80, 62, 22)
    s.text(556, 52, "INVOICE 2207", 17, f, anchor="right")
    s.text(556, 70, "14 March", 9.5, f, anchor="right")
    s.text(56, 110, "Billed to", 8.5, f, ink=90)
    for i, line in enumerate(["North Quay Rowing Club", "Boathouse 3", "Harbour Road"]):
        s.text(56, 124 + 13 * i, line, 10, f)
    xs = [56, 296, 376, 466, 556]
    y0, h = 176, 24
    s.rule(56, y0, 556, y0, 1.2)
    s.rule(56, y0 + h, 556, y0 + h, 0.5)
    for c, head in enumerate(["Description", "Quantity", "Price", "Amount"]):
        s.text(xs[c] if c == 0 else xs[c + 1], y0 + 16, head, 9.5, f, anchor="left" if c == 0 else "right")
    items = [("Oars , a pair", "4", "85.00", "340.00"), ("Life jackets", "12", "42.50", "510.00"), ("Rope , 10 metres", "3", "19.00", "57.00"), ("Boat paint , white", "2", "31.00", "62.00")]
    for r, item in enumerate(items, 1):
        for c, v in enumerate(item):
            s.text(xs[c] if c == 0 else xs[c + 1], y0 + h * r + 16, v, 9.5, f, anchor="left" if c == 0 else "right")
        s.rule(56, y0 + h * (r + 1), 556, y0 + h * (r + 1), 0.25, ink=120)
    y = y0 + h * 5
    for label, v in [("Subtotal", "969.00"), ("Delivery", "25.00"), ("Total", "994.00")]:
        y += 20
        s.text(466, y, label, 9.5, f, anchor="right")
        s.text(556, y, v, 9.5, f, anchor="right")
    s.rule(396, y - 14, 556, y - 14, 0.8)
    s.rule(396, y + 6, 556, y + 6, 0.8)
    s.rule(396, y + 8.5, 556, y + 8.5, 0.8)
    y += 60
    s.frame(56, y, 330, y + 62, 0.6)
    s.text(66, y + 18, "How to pay", 10.5, f)
    s.text(66, y + 34, "At the desk , or to account 0042 7718", 9, f)
    s.text(66, y + 48, "Please give the number of this bill", 9, f)
    pen(s, 410, y + 40, 110, 34, 12, 1.4)
    s.rule(396, y + 46, 556, y + 46, 0.5)
    s.text(476, y + 58, "R. Halden , treasurer", 9, f, anchor="middle")
    y += 110
    x, rng = 56, random.Random(4)
    while x < 230:
        bar = rng.choice([0.8, 0.8, 1.6, 2.4])
        s.draw.rectangle([v * s.k for v in (x, y, x + bar, y + 40)], fill=0)
        x += bar + rng.choice([0.8, 1.6, 2.4])
    s.text(143, y + 52, "2207 0014 0994", 9, f, anchor="middle")
    s.text(297, 806, "North Quay Chandlery - Harbour Road 8 - open every day", 8, f, anchor="middle", ink=90)


def h_newsletter(s):
    """No form: two columns with a rule between, a chart with its axes, a framed note, a list of contents."""
    ar, en = "plex", "inter"
    s.text(539, 64, "نشرة المرفأ", 26, ar)
    s.text(56, 60, "Issue 31", 10, en)
    s.rule(56, 78, 539, 78, 2.5)
    s.rule(56, 81.5, 539, 81.5, 0.5)
    y = paragraph(s, 310, 104, 539, AR_TEXT, 11, ar, leading=1.7, lines=12)
    s.rule(297, 92, 297, 430, 0.4)
    s.text(56, 106, "In this issue", 13, en)
    yy = 128
    for title, page in [("The new pier", "2"), ("Winter berths", "4"), ("Letters", "5"), ("Tides in March", "7"), ("Boats for sale", "9"), ("The last page", "12")]:
        b = s.text(56, yy, title, 10, en)
        p = s.text(284, yy, page, 10, en, anchor="right")
        s.marks(b[2] + 4, yy, "." * int((p[0] - b[2] - 8) / (face(en, 10).getlength(".") / s.k)), 10, en)
        yy += 17
    yy += 14
    s.text(56, yy, "Guests by month", 11, en)
    base = yy + 130
    s.rule(76, yy + 14, 76, base, 0.8)
    s.rule(76, base, 284, base, 0.8)
    for i in range(1, 5):
        s.rule(76, base - 26 * i, 284, base - 26 * i, 0.25, ink=150)
        s.text(72, base - 26 * i + 3, str(20 * i), 7.5, en, anchor="right")
    for i, v in enumerate([22, 35, 48, 77, 101, 84]):
        x = 86 + 33 * i
        s.draw.rectangle([q * s.k for q in (x, base - v, x + 20, base)], fill=90 + 25 * (i % 3))
        s.text(x + 10, base + 11, "JFMAMJ"[i], 8, en, anchor="middle")
    y = max(y, 440) + 8
    s.frame(56, y, 539, y + 84, 1.0, fill=238)
    s.text(527, y + 22, "تنبيه", 13, ar)
    paragraph(s, 68, y + 42, 527, AR_TEXT[8:], 10.5, ar, leading=1.7, lines=2)
    y += 110
    photo(s, 310, y, 539, y + 120, 8)
    paragraph(s, 56, y + 8, 290, EN_TEXT, 9.5, en, leading=1.55, lines=8)
    y += 150
    s.rule(56, y, 160, y, 0.4)
    s.text(56, y + 12, "1 Counted at the gate , not at the berth .", 7.5, en)
    s.text(297, 812, "3", 9, en, anchor="middle")


# ------------------------------------------------------------------ wear


# ------------------------------------------------------------------ third set


def bar(s, x0, y0, x1, y1, shade):
    s.draw.rectangle([v * s.k for v in (x0, y0, x1, y1)], fill=shade)


def grid(s, xs, ys, width=0.5, ink=0):
    for y in ys:
        s.rule(xs[0], y, xs[-1], y, width, ink)
    for x in xs:
        s.rule(x, ys[0], x, ys[-1], width, ink)


def l_ar_leave(s):
    """Arabic: white words on a dark bar, tinted label cells, typed dates, a table of approvals."""
    f = "plex"
    logo(s, 520, 52, 17)
    s.text(492, 50, "مركز الخليج للأنشطة البحرية", 12.5, f)
    s.text(492, 66, "إدارة شؤون العاملين", 9, f)
    s.text(56, 50, "نموذج رقم 14", 8.5, f, anchor="left")
    bar(s, 45, 82, 550, 106, 60)
    s.text(297, 99, "طلب إجازة", 14, f, anchor="middle", ink=255)
    y = 120
    bar(s, 45, y, 550, y + 18, 205)
    s.text(542, y + 13, "بيانات العامل", 10, f)
    y += 18
    h = 24
    for i, (right, left) in enumerate([("الاسم", "الرقم الوظيفي"), ("القسم", "المسمى الوظيفي"), ("الجوال", "تاريخ المباشرة")]):
        t = y + i * h
        for x1, label in [(550, right), (297, left)]:
            bar(s, x1 - 92, t, x1, t + h, 236)
            s.text(x1 - 6, t + 16, label, 9.5, f)
        s.blank("cell", [297, t, 458, t + h], right)
        s.blank("cell", [45, t, 205, t + h], left, "date" if "تاريخ" in left else "text")
    grid(s, [45, 205, 297, 458, 550], [y + i * h for i in range(4)], 0.5, 90)
    y += 3 * h + 16
    bar(s, 45, y, 550, y + 18, 205)
    s.text(542, y + 13, "نوع الإجازة", 10, f)
    y += 38
    for row in [["سنوية", "مرضية", "اضطرارية"], ["أمومة", "دراسية", "أخرى"]]:
        x = 540
        for label in row:
            s.tick(x - 9, y - 8.5, 9, label, 0.6)
            b = s.text(x - 14, y, label, 10, f)
            x -= 168
        if "أخرى" in row:
            s.write_line(60, y + 1, b[0] - 5, "أخرى", how="dots", step=3.2)
        y += 22
    y += 14
    typed = "____/____/______"
    wide = face(f, 10.5).getlength(typed, direction="ltr") / s.k
    for x, label in [(540, "تبدأ في"), (350, "وتنتهي في")]:
        b = s.text(x, y, label, 10.5, f)
        s.marks(b[0] - 6 - wide, y, typed, 10.5, f)
        s.blank("line", [b[0] - 6 - wide, y - 14, b[0] - 6, y + 1], label, "date")
    b = s.text(165, y, "عدد الأيام", 10.5, f)
    s.write_box(60, y - 13, b[0] - 6, y + 6, "عدد الأيام", width=0.6)
    y += 24
    s.frame(45, y, 550, y + 72, 0.6)
    b = s.text(543, y + 14, "أسباب الطلب:", 9.5, f)
    s.blank("caption", [45, y + 18, 550, y + 72], "أسباب الطلب")
    y += 92
    y = paragraph(s, 45, y, 550, AR_TEXT, 9.5, f, leading=1.75, lines=3)
    y += 14
    xs = [45, 190, 335, 480, 550]
    heads = ["شؤون العاملين", "المدير المباشر", "مقدم الطلب"]
    ys = [y, y + 20, y + 42, y + 78, y + 100]
    bar(s, xs[0], ys[0], xs[4], ys[1], 222)
    for c, head in enumerate(heads):
        s.text((xs[c] + xs[c + 1]) / 2, y + 14, head, 9.5, f, anchor="middle")
    for r, label in enumerate(["الاسم", "التوقيع", "التاريخ"]):
        s.text(543, (ys[r + 1] + ys[r + 2]) / 2 + 4, label, 9.5, f)
        for c, head in enumerate(heads):
            s.blank("cell", [xs[c], ys[r + 1], xs[c + 1], ys[r + 2]], head, "date" if r == 2 else "signature" if r == 1 else "text")
    grid(s, xs, ys, 0.6)
    s.text(297, 812, "تحفظ نسخة من هذا النموذج في ملف العامل", 8, f, anchor="middle")


def l_en_health(s):
    """English: questions with a column of yes and one of no and no lines round them, captions at the start of their lines."""
    s.text(54, 58, "Open water week", 9)
    s.text(54, 82, "Health questionnaire", 18)
    s.rule(54, 92, 558, 92, 0.8)
    for x, end, label in [(54, 330, "Participant"), (344, 402, "Age"), (416, 558, "Group")]:
        b = s.text(x, 118, label, 10.5)
        s.write_line(b[2] + 6, 119.5, end, label, width=0.5)
    y = 152
    s.text(54, y, "Do you have now , or did you have in the last two years :", 10.5)
    s.text(486, y, "Yes", 9.5, anchor="middle")
    s.text(534, y, "No", 9.5, anchor="middle")
    for i, question in enumerate(
        [
            "Asthma or another trouble with breathing",
            "Pain in the chest when you climb the stairs",
            "Ear infections , or trouble with pressure",
            "Fits , fainting or dizzy spells",
            "An operation that still needs care",
            "Medicine that you take every day",
            "An allergy to food , stings or plasters",
        ]
    ):
        y += 20
        s.text(54, y, f"{i + 1}.", 10)
        s.text(72, y, question, 10)
        for x in (486, 534):
            # Of a long question a name keeps the first words.
            s.tick(x - 4.5, y - 8, 9, " ".join(question.split(" , ")[0].split()[:6]), 0.6)
    y += 34
    s.text(54, y, "If you ticked yes , please say when it was and how it was treated :", 10.5)
    for i in range(3):
        y += 21
        s.write_line(54, y, 558, "If you ticked yes" if i == 0 else "", width=0.5)
    y += 36
    s.text(54, y, "In an emergency we call", 12)
    y += 32
    for x0, x1, label in [(54, 250, "Name"), (266, 400, "Relationship"), (416, 558, "Telephone")]:
        s.write_line(x0, y, x1, label, width=0.5)
        s.text(x0, y + 10.5, label, 8)
    y += 34
    y = paragraph(s, 54, y, 558, EN_TEXT, 9, "noto", lines=4)
    y += 44
    for x0, x1, label, kind in [(54, 300, "Signature of participant", "signature"), (380, 558, "Date signed", "date")]:
        s.write_line(x0, y, x1, label, kind, width=0.5)
        s.text(x0, y + 10.5, label, 8)
    s.text(558, 762, "HQ-2", 7.5, anchor="right")


def l_bi_delivery(s):
    """Two languages: a label at both ends of each line, an items table with every other row tinted, totals."""
    logo(s, 66, 56, 18)
    s.text(92, 52, "Quayside Supplies", 12, "inter")
    s.text(92, 66, "Boats , ropes and sails", 8, "inter")
    s.text(548, 52, "مؤسسة الرصيف للتوريد", 13, "tajawal")
    s.text(548, 67, "قوارب وحبال وأشرعة", 9.5, "tajawal")
    s.text(286, 104, "Delivery note", 13, "inter", anchor="right")
    s.text(376, 104, "سند تسليم", 15, "tajawal")

    def both(x0, y, x1, en, ar, kind="text"):
        a = s.text(x0, y, en, 9, "inter")
        b = s.text(x1, y, ar, 10.5, "tajawal")
        s.rule(a[2] + 5, y + 2, b[0] - 5, y + 2, 0.5)
        s.blank("line", [a[2] + 5, y - 14, b[0] - 5, y + 2], en, kind, also=ar)

    y = 134
    both(48, y, 548, "Customer", "العميل")
    both(48, y + 24, 548, "Place of delivery", "موقع التسليم")
    both(48, y + 48, 290, "Order number", "رقم الطلب")
    both(306, y + 48, 548, "Date", "التاريخ", "date")
    y += 66
    xs = [48, 78, 300, 366, 440, 548]
    heads = [("No.", "م"), ("Description", "الوصف"), ("Unit", "الوحدة"), ("Quantity", "الكمية"), ("Remarks", "ملاحظات")]
    bar(s, xs[0], y, xs[5], y + 28, 200)
    for c, (en, ar) in enumerate(heads):
        s.text((xs[c] + xs[c + 1]) / 2, y + 11, ar, 10, "tajawal", anchor="middle")
        s.text((xs[c] + xs[c + 1]) / 2, y + 23, en, 8, "inter", anchor="middle")
    ys = [y] + [y + 28 + 19 * i for i in range(9)]
    for r in range(8):
        t = ys[r + 1]
        if r % 2:
            bar(s, xs[0], t, xs[5], t + 19, 240)
        s.text((xs[0] + xs[1]) / 2, t + 13, str(r + 1), 8.5, "inter", anchor="middle")
        for c in range(1, 5):
            s.blank("cell", [xs[c], t, xs[c + 1], t + 19], heads[c][0], also=heads[c][1])
    grid(s, xs, ys, 0.45, 110)
    y = ys[-1] + 8
    s.frame(300, y, 548, y + 22, 0.6)
    s.rule(440, y, 440, y + 22, 0.6)
    s.text(306, y + 14.5, "Total pieces", 8.5, "inter")
    s.text(434, y + 14.5, "مجموع القطع", 10, "tajawal")
    s.blank("cell", [440, y, 548, y + 22], "Total pieces", also="مجموع القطع")
    y += 48
    s.text(48, y, "The goods arrived", 9, "inter")
    s.text(548, y, "وصلت البضاعة", 10.5, "tajawal")
    x = 150
    for en, ar in [("complete", "كاملة"), ("damaged", "تالفة"), ("short", "ناقصة")]:
        s.frame(x, y - 8, x + 9, y + 1, 0.6)
        s.blank("tick", [x, y - 8, x + 9, y + 1], en, "checkbox", also=ar)
        a = s.text(x + 13, y, en, 9, "inter")
        b = s.text(a[2] + 4, y, ar, 10, "tajawal", anchor="left")
        x = b[2] + 22
    y += 30
    for x0, x1, en, ar, kind in [
        (48, 208, "Received by", "المستلم", "text"),
        (220, 390, "Signature", "التوقيع", "signature"),
        (402, 548, "Time", "الوقت", "text"),
    ]:
        s.text(x0, y, en, 8.5, "inter")
        s.text(x1, y, ar, 10, "tajawal")
        s.frame(x0, y + 5, x1, y + 37, 0.6)
        s.blank("box", [x0, y + 5, x1, y + 37], en, kind, also=ar)
    y += 60
    y = paragraph(s, 48, y, 548, EN_TEXT, 8, "inter", lines=3)
    paragraph(s, 48, y + 4, 548, AR_TEXT, 9.5, "tajawal", lines=3)


def l_en_permit(s):
    """English with serifs: rounded boxes with their labels small inside them, letter boxes in groups, circles in a
    column, an office's tinted panel."""
    f = "amiri"

    def section(y, n, title):
        bar(s, 50, y - 11, 64, y + 3, 0)
        s.text(57, y, str(n), 10, "inter", anchor="middle", ink=255)
        s.text(72, y, title, 13, f)

    def boxed(y, high, *boxes):
        for label, x0, x1, kind in boxes:
            round_box(s, x0, y, x1, y + high, 4, 0.6, ink=60)
            s.text(x0 + 6, y + 10, label, 8, f)
            s.blank("caption", [x0, y + 12, x1, y + high], label, kind)

    s.text(50, 62, "Permit to keep a boat on the beach", 19, f)
    s.text(545, 62, "B-7", 11, "inter", anchor="right")
    section(96, 1, "The owner")
    boxed(108, 33, ("Given names", 50, 290, "text"), ("Family name", 300, 545, "text"))
    boxed(147, 33, ("Street and house number", 50, 400, "text"), ("Post code", 410, 545, "text"))
    s.text(50, 205, "Date of birth", 11, f)
    x = 130
    for n, part in [(2, "day"), (2, "month"), (4, "year")]:
        s.comb(x, 192, n, 15, 18, "Date of birth", 0.5, also=part)
        s.text(x + n * 7.5, 219, part, 8, f, anchor="middle")
        x += n * 15 + 12
    section(250, 2, "The boat")
    y = 272
    for label in ["Rowing boat", "Sailing boat", "Motor boat", "Another kind :"]:
        s.option(57, y - 4, 4.6, label.rstrip(" :"), 0.6)
        b = s.text(68, y, label, 11.5, f)
        y += 18
    s.write_line(b[2] + 5, y - 17, 300, "Another kind", width=0.5)
    y += 8
    for x, end, label in [(50, 250, "Length in metres"), (262, 545, "Name and colour")]:
        b = s.text(x, y, label, 11.5, f)
        s.write_line(b[2] + 5, y, end, label, how="dots", step=2.6, size=0.8)
    y += 34
    section(y, 3, "What you sign for")
    y = paragraph(s, 50, y + 20, 545, EN_TEXT[10:], 10.5, f, lines=4)
    y += 6
    s.tick(50, y - 8.5, 9.5, "I have read the rules of the beach", 0.6)
    s.text(66, y, "I have read the rules of the beach", 11.5, f)
    y += 16
    boxed(y, 48, ("Signature", 50, 360, "signature"), ("Date", 370, 545, "date"))
    y += 66
    bar(s, 50, y, 545, y + 58, 224)
    s.text(60, y + 17, "For the harbour office", 11, f)
    for x, end, label in [(60, 290, "Permit number"), (306, 535, "Valid until")]:
        b = s.text(x, y + 42, label, 11, f)
        s.write_line(b[2] + 5, y + 43.5, end, label, "date" if "until" in label else "text", width=0.5)


def squares(s, x0, y0, side, n=25, seed=5):
    """The small squares of a code a phone reads, with its three corner marks."""
    rng = random.Random(seed)
    cell = side / n
    corner = lambda i, j: (i < 8 and j < 8) or (i < 8 and j >= n - 8) or (i >= n - 8 and j < 8)
    for i in range(n):
        for j in range(n):
            if not corner(i, j) and rng.random() < 0.48:
                bar(s, x0 + j * cell, y0 + i * cell, x0 + (j + 1) * cell, y0 + (i + 1) * cell, 0)
    for i, j in [(0, 0), (0, n - 7), (n - 7, 0)]:
        x, y = x0 + j * cell, y0 + i * cell
        bar(s, x, y, x + 7 * cell, y + 7 * cell, 0)
        bar(s, x + cell, y + cell, x + 6 * cell, y + 6 * cell, 255)
        bar(s, x + 2 * cell, y + 2 * cell, x + 5 * cell, y + 5 * cell, 0)


def l_receipt(s):
    """Nothing to fill in: a receipt that is written out, signed and stamped, with a table of figures and two codes."""
    logo(s, 372, 48, 16)
    s.text(346, 46, "مركز الخليج للأنشطة البحرية", 11.5, "plex")
    s.text(346, 60, "إيصال استلام رسوم", 9.5, "plex")
    squares(s, 36, 30, 58)
    s.rule(34, 98, 386, 98, 1.0)
    y = 118
    for label, value in [("رقم الإيصال:", "20417"), ("التاريخ:", "12/04/1447"), ("استلمنا من:", "فريق المرفأ للناشئين"), ("مقابل:", "دورة الإبحار للمبتدئين")]:
        b = s.text(384, y, label, 10, "plex")
        s.text(b[0] - 8, y, value, 10, "plex", anchor="right", dir="rtl")
        y += 18
    y += 6
    xs = [34, 110, 180, 330, 386]
    rows = [("المبلغ", "العدد", "البيان", "م"), ("450.00", "1", "رسوم الدورة", "1"), ("120.00", "2", "سترة نجاة", "2"), ("35.00", "1", "دليل المتدرب", "3"), ("60.00", "4", "وجبة خفيفة", "4")]
    for r, row in enumerate(rows):
        t = y + r * 18
        if r == 0 or r % 2 == 0:
            bar(s, xs[0], t, xs[4], t + 18, 210 if r == 0 else 238)
        for c, text in enumerate(row):
            s.text((xs[c] + xs[c + 1]) / 2, t + 12.5, text, 9, "plex", anchor="middle")
        s.rule(xs[0], t + 18, xs[4], t + 18, 0.5, 80)
    y += 5 * 18
    s.text(330, y + 16, "المجموع", 10, "plex")
    s.text(72, y + 16, "665.00", 10, "plex", anchor="middle")
    s.rule(34, y + 22, 386, y + 22, 1.2)
    y += 44
    y = paragraph(s, 34, y, 386, AR_TEXT, 8.5, "plex", leading=1.7, lines=4)
    y += 40
    s.rule(220, y, 380, y, 0.6)
    s.text(300, y + 13, "توقيع المستلم", 9, "plex", anchor="middle")
    pen(s, 246, y - 1, 100, 24, 11)
    stamp(s, 120, y - 10, 34, "مدفوع", "plex")
    y += 44
    x = 34
    rng = random.Random(9)
    while x < 200:
        w = rng.choice([0.8, 0.8, 1.6, 2.4])
        bar(s, x, y, x + w, y + 26, 0)
        x += w + rng.choice([0.8, 1.6, 2.4])
    s.text(117, y + 36, "7 204170 12044", 8, "inter", anchor="middle")
    s.text(386, y + 30, "صفحة 1 من 1", 8, "plex")


def noise_layer(rng, size, sigma):
    """Grain with a standard deviation of `sigma` levels round 128: three even
    noises averaged, which is close enough to a bell."""
    layers = [Image.frombytes("L", size, rng.randbytes(size[0] * size[1])) for _ in range(3)]
    mean = Image.blend(Image.blend(layers[0], layers[1], 0.5), layers[2], 1 / 3)
    k = sigma / (74 / math.sqrt(3))
    return mean.point(lambda v: max(0, min(255, round(128 + (v - 127.5) * k))))


def speckle(rng, image, count):
    """Dust: small dark and light specks."""
    d = ImageDraw.Draw(image)
    w, h = image.size
    for _ in range(count):
        x, y = rng.randrange(w), rng.randrange(h)
        r = rng.choice([0, 0, 0, 1])
        d.rectangle([x, y, x + r, y + rng.choice([0, r])], fill=rng.choice([40, 70, 100, 255]))


def shade_edge(image, edge, reach, dark):
    """A shadow that falls from one edge inwards, as at a book's spine or under a lid."""
    w, h = image.size
    along = w if edge in ("left", "right") else h
    ramp = Image.new("L", (along, 1))
    px = ramp.load()
    for i in range(along):
        d = (i if edge in ("left", "top") else along - 1 - i) / (reach * along)
        px[i, 0] = round(255 * (1 - dark * max(0.0, 1 - d) ** 1.6))
    if edge in ("left", "right"):
        mask = ramp.resize((w, h))
    else:
        mask = ramp.rotate(-90, expand=True).resize((w, h))
    return ImageChops.multiply(image, mask)


def reduce_to(image, size, dpi):
    return image.resize((round(size[0] * dpi / 72), round(size[1] * dpi / 72)), Image.BOX)


WEAR = {
    # A straight scan in black and white, as an office machine makes it.
    "bw": {"dpi": 200, "bilevel": True},
    # A straight scan in grey.
    "grey": {"dpi": 150, "quality": 70, "paper": 246, "ink": 24},
    "a": {"dpi": 150, "angle": 0.7, "blur": 0.6, "paper": 238, "ink": 40, "noise": 7, "specks": 350, "quality": 35},
    "b": {
        "dpi": 150,
        "angle": -1.8,
        "blur": 0.7,
        "paper": 214,
        "ink": 98,
        "noise": 4,
        "specks": 200,
        "shadow": ("left", 0.3, 0.5),
        "broken": 0.09,
        "quality": 35,
    },
    # An office copier: black and white, grain made into black and white too.
    "c": {"dpi": 200, "angle": 1.1, "blur": 0.7, "ink": 20, "noise": 16, "specks": 120, "bilevel": True, "cut": 176},
    # A phone's photo of a sheet on a dark table: sides that are not parallel,
    # light from one corner, and a page as many points wide as it has pixels.
    "d": {
        "dpi": 200,
        "photo": (1240, 1754),
        "corners": ((0.035, 0.03), (0.972, 0.021), (0.985, 0.972), (0.018, 0.981)),
        "blur": 0.7,
        "paper": 228,
        "ink": 52,
        "noise": 4,
        "light": 0.34,
        "quality": 45,
    },
    # A small file from a slow scanner: few dots to the inch, turned far.
    "e": {"dpi": 110, "angle": -2.6, "blur": 0.35, "paper": 243, "ink": 34, "noise": 3, "specks": 40, "quality": 40},
}


def through(corners, size):
    """Where a point of the sheet lands in the photo, as the eight numbers of
    x' = (a x + b y + c) / (g x + h y + 1), y' = (d x + e y + f) / (g x + h y + 1)."""
    w, h = size
    rows, right = [], []
    for (x, y), (u, v) in zip([(0, 0), (w, 0), (w, h), (0, h)], corners):
        rows.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        right.append(u)
        rows.append([0, 0, 0, x, y, 1, -v * x, -v * y])
        right.append(v)
    # Gauss, with the largest number of a column first.
    n = 8
    for i in range(n):
        k = max(range(i, n), key=lambda r: abs(rows[r][i]))
        rows[i], rows[k], right[i], right[k] = rows[k], rows[i], right[k], right[i]
        for r in range(i + 1, n):
            m = rows[r][i] / rows[i][i]
            rows[r] = [a - m * b for a, b in zip(rows[r], rows[i])]
            right[r] -= m * right[i]
    out = [0.0] * n
    for i in reversed(range(n)):
        out[i] = (right[i] - sum(rows[i][j] * out[j] for j in range(i + 1, n))) / rows[i][i]
    return out


def photographed(image, how, rng):
    """The sheet as a phone sees it, lying on a dark table."""
    w, h = how["photo"] if image.width < image.height else how["photo"][::-1]
    corners = [(x * w, y * h) for x, y in how["corners"]]
    # Pillow asks where in the sheet each point of the photo comes from: the
    # way there, turned round.
    a, b, c, d, e, f, g, i = through(corners, image.size)
    det = lambda p, q, r, t: p * t - q * r
    m = [
        det(e, f, i, 1), -det(b, c, i, 1), det(b, c, e, f),
        -det(d, f, g, 1), det(a, c, g, 1), -det(a, c, d, f),
        det(d, e, g, i), -det(a, b, g, i), det(a, b, d, e),
    ]
    m = [v / m[8] for v in m[:8]]
    table = Image.new("L", (w, h), 38)
    sheet = image.transform((w, h), Image.PERSPECTIVE, m, Image.BICUBIC)
    cover = Image.new("L", image.size, 255).transform((w, h), Image.PERSPECTIVE, m, Image.BILINEAR)
    table.paste(sheet, (0, 0), cover)
    # Light falls off from the top left to the bottom right.
    ramp = Image.new("L", (64, 64))
    ramp.putdata([round(255 * (1 - how["light"] * ((x + y) / 126) ** 1.5)) for y in range(64) for x in range(64)])
    return ImageChops.multiply(table, ramp.resize((w, h), Image.BICUBIC)), corners


def wear(sheet, how, rng):
    """The sheet as the scanner hands it over: (picture, bytes, colour space bits)."""
    image = reduce_to(sheet.image, sheet.size, how["dpi"])
    paper, ink = how.get("paper", 255), how.get("ink", 0)
    if paper != 255 or ink != 0:
        image = image.point(lambda v: round(ink + (paper - ink) * v / 255))
    if how.get("photo"):
        image, _ = photographed(image, how, rng)
    if how.get("angle"):
        image = image.rotate(how["angle"], resample=Image.BICUBIC, fillcolor=paper)
    if how.get("blur"):
        image = image.filter(ImageFilter.GaussianBlur(how["blur"]))
    if how.get("shadow"):
        image = shade_edge(image, *how["shadow"])
    if how.get("noise"):
        image = ImageChops.add(image, noise_layer(rng, image.size, how["noise"]), 1, -128)
    if how.get("specks"):
        speckle(rng, image, how["specks"])
    if how.get("bilevel"):
        return image.point(lambda v: 255 if v >= how.get("cut", 150) else 0).convert("1")
    return image


def encoded(image, how):
    """The picture as a PDF image XObject's dictionary entries and its bytes."""
    w, h = image.size
    if how.get("bilevel"):
        return f"/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode", zlib.compress(image.tobytes(), 9)
    out = BytesIO()
    image.save(out, "JPEG", quality=how["quality"])
    return "/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode", out.getvalue()


def pdf_of(pages, extra=None):
    """A PDF whose pages are one picture each: [(size, image, how)]. `extra`
    is content drawn after the picture, with the fonts of the 14."""
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", None]
    kids = []
    for size, image, how, place in pages:
        entries, data = encoded(image, how)
        w, h = image.size
        number = len(objects) + 1
        kids.append(number)
        x, y, pw, ph = place or (0, 0, size[0], size[1])
        content = f"q {pw:.2f} 0 0 {ph:.2f} {x:.2f} {size[1] - y - ph:.2f} cm /Im0 Do Q\n" + (extra or "")
        body = content.encode("latin-1")
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {size[0]:g} {size[1]:g}] /Contents {number + 1} 0 R "
            f"/Resources << /XObject << /Im0 {number + 2} 0 R >> /Font << /F1 << /Type /Font /Subtype /Type1 "
            f"/BaseFont /Helvetica /Encoding /WinAnsiEncoding >> >> >> >>".encode()
        )
        objects.append(b"<< /Length %d >>\nstream\n%s\nendstream" % (len(body), body))
        objects.append(
            f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} {entries} /Length {len(data)} >>\nstream\n".encode()
            + data
            + b"\nendstream"
        )
    objects[1] = f"<< /Type /Pages /Count {len(kids)} /Kids [{' '.join(f'{k} 0 R' for k in kids)}] >>".encode()
    out = bytearray(b"%PDF-1.5\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objects):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % (i + 1) + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for offset in offsets:
        out += b"%010d 00000 n \n" % offset
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    return bytes(out)


FIRST = {
    "en-lines": (en_lines, "grey"),
    "ar-lines": (ar_lines, "bw"),
    "en-boxes": (en_boxes, "bw"),
    "ar-table": (ar_table, "grey"),
    "ar-dots": (ar_dots, "bw"),
    "en-comb": (en_comb, "grey"),
    "bi-form": (bi_form, "bw"),
    "printed": (printed, "grey"),
}


A5 = (419.53, 595.28)

HELD_OUT = {
    "cells": (h_en_cells, LETTER, "bw", "ce"),
    "letter": (h_ar_letter_form, A4, "grey", "cd"),
    "agreement": (h_en_agreement, LETTER, "bw", "de"),
    "schedule": (h_ar_schedule, A4[::-1], "grey", "cd"),
    "membership": (h_bi_membership, A4, "grey", "ce"),
    "survey": (h_en_survey, LETTER, "grey", "de"),
    "pass": (h_ar_small, A5, "bw", "ce"),
    "half-filled": (h_half_filled, LETTER, "grey", "cd"),
    "invoice": (h_invoice, LETTER, "bw", "ce"),
    "newsletter": (h_newsletter, A4, "grey", "de"),
}

LATER = {
    "leave": (l_ar_leave, A4, "grey", "ce"),
    "health": (l_en_health, LETTER, "bw", "ab"),
    "delivery": (l_bi_delivery, A4, "grey", "cd"),
    "permit": (l_en_permit, A4, "bw", "bd"),
    "receipt": (l_receipt, A5, "grey", "ad"),
}


def mixed(out, truth, seed):
    """A typed page (its own letters and lines) whose lower half is a scan."""
    how = WEAR["a"] | {"angle": 0}
    rng = random.Random(f"{seed}/mixed")
    sheet = Sheet((484.0, 330.0), rng)
    scanned_part(sheet)
    x, y = 56.0, 440.0
    # Typed: a run of underscores after its label, and a drawn box.
    typed = """BT /F1 18 Tf 56 770 Td (Guest house) Tj ET
BT /F1 11 Tf 56 730 Td (Booking number: ______________________________) Tj ET
BT /F1 11 Tf 56 700 Td (Arrival) Tj ET
0.7 w 110 690 200 22 re S
BT /F1 10 Tf 56 650 Td (The part below was scanned and placed on this page.) Tj ET
"""
    image = wear(sheet, how, rng)
    (out / "mixed.pdf").write_bytes(pdf_of([(A4, image, how, (x, y, *sheet.size))], typed))
    shift = lambda r: [round(r[0] + x, 1), round(r[1] + y, 1), round(r[2] + x, 1), round(r[3] + y, 1)]
    truth["layouts"]["mixed"] = {
        "width": A4[0],
        "height": A4[1],
        "blanks": [
            {"shape": "line", "kind": "text", "rect": [143.0, 98.0, 326.0, 114.0], "label": "Booking number", "from": "page"},
            {"shape": "box", "kind": "text", "rect": [110.0, 129.9, 310.0, 151.9], "label": "Arrival", "from": "page"},
        ]
        + [b | {"rect": shift(b["rect"])} for b in sheet.blanks],
        "words": [{"text": w["text"], "bbox": shift(w["bbox"])} for w in sheet.words],
    }
    truth["files"].append({"set": "mixed", "file": "mixed.pdf", "layout": "mixed", "worn": False, "angle": 0})
    print("mixed.pdf", (out / "mixed.pdf").stat().st_size // 1024, "KB")


def build(out, only=None, seed=0):
    out.mkdir(parents=True, exist_ok=True)
    truth = {"layouts": {}, "files": []}
    for name, (layout, clean) in FIRST.items():
        if only and name not in only:
            continue
        for variant in ("clean", "a", "b"):
            how = WEAR[clean if variant == "clean" else variant]
            rng = random.Random(f"{seed}/{name}/{variant}")
            sheet = Sheet(rng=rng, broken=how.get("broken", 0.0))
            layout(sheet)
            image = wear(sheet, how, rng)
            file = f"{name}{'' if variant == 'clean' else '-' + variant}.pdf"
            (out / file).write_bytes(pdf_of([(sheet.size, image, how, None)]))
            truth["layouts"][name] = {
                "width": sheet.size[0],
                "height": sheet.size[1],
                "blanks": sheet.blanks,
                "words": sheet.words,
            }
            truth["files"].append(
                {"set": "first", "file": file, "layout": name, "worn": variant != "clean", "angle": how.get("angle", 0)}
            )
            print(file, (out / file).stat().st_size // 1024, "KB", len(sheet.blanks), "blanks")
    if not only or "mixed" in only:
        mixed(out, truth, seed)
    after = [("held-out", *item) for item in HELD_OUT.items()] + [("later", *item) for item in LATER.items()]
    for group, name, (layout, size, clean, worn) in after:
        if only and name not in only:
            continue
        for variant in ("clean", *worn):
            how = WEAR[clean if variant == "clean" else variant]
            rng = random.Random(f"{seed}/{name}/{variant}")
            sheet = Sheet(size, rng=rng)
            layout(sheet)
            image = wear(sheet, how, rng)
            file = f"{name}{'' if variant == 'clean' else '-' + variant}.pdf"
            page = tuple(map(float, image.size)) if how.get("photo") else sheet.size
            (out / file).write_bytes(pdf_of([(page, image, how, None)]))
            truth["layouts"][name] = {
                "width": sheet.size[0],
                "height": sheet.size[1],
                "blanks": sheet.blanks,
                "words": sheet.words,
            }
            entry = {"set": group, "file": file, "layout": name, "worn": variant != "clean", "angle": how.get("angle", 0)}
            if how.get("photo"):
                # Where the sheet's corners are on the page, clockwise from the
                # top left, and how far its middle row is turned.
                (a, b), (c, d), (e, f), (g, h) = entry["corners"] = [
                    [round(x * page[0], 1), round(y * page[1], 1)] for x, y in how["corners"]
                ]
                entry["page"] = list(page)
                entry["angle"] = round(-math.degrees(math.atan2((d + f) / 2 - (b + h) / 2, (c + e) / 2 - (a + g) / 2)), 2)
            truth["files"].append(entry)
            print(file, (out / file).stat().st_size // 1024, "KB", len(sheet.blanks), "blanks")
    (out / "truth.json").write_text(json.dumps(truth, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=HERE)
    parser.add_argument("--only", action="append")
    parser.add_argument("--seed", type=int, default=0)
    a = parser.parse_args()
    build(a.out, a.only, a.seed)
