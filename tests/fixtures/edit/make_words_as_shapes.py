"""words-as-shapes.pdf: bold words as Google Docs and older Chrome write them
where the font has no bold: the letters' outlines filled, and the words over
them in no strength (`/ca 0`), to be found and copied.

Made up, set in Amiri (OFL). In the same order and with the same operators as
in tests/corpus/arabic/realworld/D_gdocs_wmf_rapid_funds_guide_ar_skia_m97.pdf.

    python3 make_words_as_shapes.py     (reportlab and fontTools)
"""
import os
import re

from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.ttLib import TTFont as Outlines
from reportlab import rl_config
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

HERE = os.path.dirname(os.path.abspath(__file__))
AMIRI = os.path.join(HERE, "..", "..", "fonts", "Amiri-Regular.ttf")
INK, RED, BLUE = (0.13, 0.13, 0.13), (0.73, 0, 0), (0, 0.2, 0.4)


def number(v):
    return f"{v:.2f}".rstrip("0").rstrip(".") or "0"


def point(x, y):
    return f"{number(x)} {number(y)}"


class Page:
    """A page whose text is laid from the top left, as a browser does."""

    def __init__(self, canvas):
        self.canvas = canvas
        self.font = Outlines(AMIRI)
        self.glyphs, self.cmap = self.font.getGlyphSet(), self.font.getBestCmap()
        self.em = self.font["head"].unitsPerEm
        self.write(".75 0 0 -.75 0 841.8898 cm")

    def write(self, line):
        self.canvas._code.append(line)

    def strength(self, of):
        self.canvas.setFillAlpha(of)

    def colour(self, rgb):
        said = " ".join(number(v) for v in rgb)
        self.write(f"{said} RG {said} rg")

    def width(self, text, size):
        return pdfmetrics.stringWidth(text, "Amiri", size)

    def words(self, x, y, text, size, lean=0):
        """The text itself, in the colour and the strength there are."""
        self.canvas.setFont("Amiri", size)
        said = self.canvas.beginText()
        said.setTextTransform(1, 0, lean, -1, x, y)
        said.textOut(text)
        self.canvas.drawText(said)

    def outlines(self, x, y, text, size, lean, paint="f"):
        """The letters as one path, each drawn five times a little apart: as
        bold as an outline round them makes them. Those that are only stroked
        are drawn once."""
        k, off = size / self.em, size / 60
        places = [(0, 0), (off, 0), (-off, 0), (0, off), (0, -off)]
        for letter in text:
            if letter != " ":
                name = self.cmap[ord(letter)]
                for dx, dy in places[:1] if paint == "S" else places:
                    self.letter(name, x + dx, y + dy, k, lean)
            x += self.width(letter, size)
        if paint:
            self.write(paint)

    def letter(self, name, x, y, k, lean):
        pen = DecomposingRecordingPen(self.glyphs)
        self.glyphs[name].draw(pen)
        at = lambda p: (x + (p[0] + lean * p[1]) * k, y - p[1] * k)
        pen_at = None
        for what, points in pen.value:
            if what == "moveTo":
                pen_at = at(points[0])
                self.write(f"{point(*pen_at)} m")
            elif what == "lineTo":
                pen_at = at(points[0])
                self.write(f"{point(*pen_at)} l")
            elif what == "qCurveTo":
                off_curve = list(points[:-1])
                for n, control in enumerate(off_curve):
                    end = points[-1]
                    if n + 1 < len(off_curve):
                        after = off_curve[n + 1]
                        end = ((control[0] + after[0]) / 2, (control[1] + after[1]) / 2)
                    c, e = at(control), at(end)
                    a = [pen_at[i] + 2 / 3 * (c[i] - pen_at[i]) for i in (0, 1)]
                    b = [e[i] + 2 / 3 * (c[i] - e[i]) for i in (0, 1)]
                    self.write(f"{point(*a)} {point(*b)} {point(*e)} c")
                    pen_at = e
            elif what == "closePath":
                self.write("h")

    def line(self, x, y, size, parts):
        """Parts of a line, each (text, colour, bold, lean)."""
        for text, rgb, bold, lean in parts:
            self.colour(rgb)
            if bold:
                for word in re.findall(r"\S+ ?", text):
                    self.strength(1)
                    self.colour(rgb)
                    self.outlines(x, y, word, size, lean)
                    self.colour((0, 0, 0))
                    self.strength(0)
                    self.words(x, y, word, size, lean)
                    x += self.width(word, size)
                self.strength(1)
            else:
                self.words(x, y, text, size, lean)
                x += self.width(text, size)


def make():
    path = os.path.join(HERE, "words-as-shapes.pdf")
    rl_config.useA85 = 0
    pdfmetrics.registerFont(TTFont("Amiri", AMIRI))
    canvas = Canvas(path, pagesize=(595.2756, 841.8898), invariant=1, pageCompression=1)
    canvas.setTitle("Words drawn as shapes")
    page = Page(canvas)
    plain = lambda text: (text, INK, False, 0)
    page.line(53, 90, 24, [("Quarterly report for the board", BLUE, True, 0)])
    page.line(
        53,
        140,
        16,
        [
            plain("The "),
            ("first payment", INK, True, 0),
            plain(" was made on 3 May and the rest is "),
            ("overdue", RED, True, 0),
            plain(" since then."),
        ],
    )
    page.line(53, 190, 16, [plain("Nothing else on this page is to change.")])
    page.line(53, 230, 16, [("Kept for seven years", INK, True, 0.25)])
    # Stripes, which no one colour covers.
    for n in range(60):
        page.colour((0.75, 0.85, 1) if n % 2 else (1, 0.85, 0.75))
        page.write(f"{40 + 8 * n} 268 8 40 re f")
    page.line(53, 295, 20, [("A heading on stripes", INK, True, 0)])
    page.line(53, 350, 16, [plain("The last line of the page.")])
    canvas.showPage()

    # What no path right before its words tells.
    page = Page(canvas)
    # Every shape first and every text after them.
    page.colour(BLUE)
    page.outlines(53, 90, "Drawn before all else", 20, 0)
    page.line(53, 130, 16, [plain("A line that comes between the two.")])
    page.strength(0)
    page.words(53, 90, "Drawn before all else", 20)
    page.strength(1)
    # Two texts far apart, drawn as one path.
    page.colour(INK)
    for x, text in [(53, "Amount"), (400, "Date")]:
        page.outlines(x, 180, text, 16, 0, paint="")
    page.write("f")
    page.strength(0)
    canvas.setFont("Amiri", 16)
    said = canvas.beginText()
    said.setTextTransform(1, 0, 0, -1, 53, 180)
    said.textOut("Amount")
    said.setTextTransform(1, 0, 0, -1, 400, 180)
    said.textOut("Date")
    canvas.drawText(said)
    page.strength(1)
    # Letters that are hollow.
    page.write("1 w")
    page.colour(RED)
    page.outlines(53, 240, "Hollow words", 32, 0, paint="S")
    page.strength(0)
    page.words(53, 240, "Hollow words", 32)
    page.strength(1)
    page.line(53, 290, 16, [plain("The last line of this page.")])
    canvas.showPage()
    canvas.save()


if __name__ == "__main__":
    make()
