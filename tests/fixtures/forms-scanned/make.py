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

A file is worn in one of these ways, on top of its JPEG:
  a   turned 0.7 degrees, noisy, speckled, a little blurred, JPEG quality 35
  b   turned -1.8 degrees, faint, a shadowed edge, broken lines, quality 35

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


# ------------------------------------------------------------------ wear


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
}


def wear(sheet, how, rng):
    """The sheet as the scanner hands it over: (picture, bytes, colour space bits)."""
    image = reduce_to(sheet.image, sheet.size, how["dpi"])
    paper, ink = how.get("paper", 255), how.get("ink", 0)
    if paper != 255 or ink != 0:
        image = image.point(lambda v: round(ink + (paper - ink) * v / 255))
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
        return image.point(lambda v: 255 if v >= 150 else 0).convert("1")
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
    (out / "truth.json").write_text(json.dumps(truth, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=HERE)
    parser.add_argument("--only", action="append")
    parser.add_argument("--seed", type=int, default=0)
    a = parser.parse_args()
    build(a.out, a.only, a.seed)
