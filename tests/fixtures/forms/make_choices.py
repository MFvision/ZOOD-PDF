#!/usr/bin/env python3
"""Forms with drop-downs and lists, as HR departments send them. No real data.

  choices-plain.pdf  every kind of choice field, with no script in the file:
                     a plain drop-down, one whose stored values differ from
                     what it shows, one that can be typed into, a list, a
                     list of several, Arabic options, fields under a parent,
                     a font the file does not hold, and beside them a text
                     field of a set length, one of boxes (comb), a read-only
                     one, a required one, a tick box and two radio buttons
  choices-calc.pdf   choices and ticks that fill other fields in: a product
                     by AFSimple_Calculate, a label by the form's own
                     function, a drop-down that commits as it is chosen and
                     has keystroke, validation and format scripts, a drop-down
                     whose own keystroke script writes into another field,
                     and a tick box and radio buttons that a sum follows

  choices-list-ar.pdf  lists (not drop-downs) of Arabic options: one stored
                     under Latin values, one of several, and a Latin list

  choices-typed.pdf  drop-downs that can be typed into: Latin options, Arabic
                     options stored under Latin values, and beside them one
                     that can only be chosen from
  choices-typed-calc.pdf  a drop-down that can be typed into, whose number
                     the form checks (1 to 30) and doubles into another field

Written by hand, byte by byte, so nothing else decides what is in them:

  python3 tests/fixtures/forms/make_choices.py
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent

COMBO = 1 << 17
EDIT = 1 << 18
MULTI = 1 << 21
COMMIT_ON_CHANGE = 1 << 26
RADIO = 1 << 15
NO_TOGGLE_TO_OFF = 1 << 14
READ_ONLY = 1
REQUIRED = 2
COMB = 1 << 24

DA = b"/DA (/Helv 11 Tf 0 g)"


def pdf(objects: list[bytes]) -> bytes:
    out = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def stream(data: bytes, extra: bytes = b"") -> bytes:
    return b"<< /Length " + str(len(data)).encode() + extra + b" >>\nstream\n" + data + b"\nendstream"


def text(value: str) -> bytes:
    """A PDF text string: plain when it is ASCII, else UTF-16BE with its mark, in hex."""
    if all(32 <= ord(c) < 127 and c not in "()\\" for c in value):
        return b"(" + value.encode() + b")"
    return b"<" + ("\ufeff" + value).encode("utf-16-be").hex().upper().encode() + b">"


def script(source: str) -> bytes:
    hexed = ("\ufeff" + source).encode("utf-16-be").hex().upper().encode()
    return b"<< /S /JavaScript /JS <" + hexed + b"> >>"


def options(items) -> bytes:
    """/Opt: a plain string each, or an [export, shown] pair."""
    parts = []
    for item in items:
        if isinstance(item, tuple):
            parts.append(b"[" + text(item[0]) + b" " + text(item[1]) + b"]")
        else:
            parts.append(text(item))
    return b"/Opt [" + b" ".join(parts) + b"]"


def rect(x: int, top: int, w: int, h: int = 22) -> bytes:
    return f"/Rect [{x} {top} {x + w} {top + h}]".encode()


class Form:
    """Objects 1-5 are the catalog, the page tree, the page, its content and its font."""

    def __init__(self, title: str):
        self.title = title
        self.objects: list[bytes] = [b""] * 5
        self.roots: list[int] = []
        self.annots: list[int] = []
        self.order: list[int] = []
        self.labels: list[tuple[int, int, str]] = []
        self.library: str | None = None

    def add(self, body: bytes) -> int:
        self.objects.append(body)
        return len(self.objects)

    def label(self, x: int, y: int, words: str) -> None:
        self.labels.append((x, y, words))

    def field(self, body: bytes, calculated: bool = False, root: bool = True) -> int:
        """A field that is its own widget."""
        number = self.add(b"<< /Type /Annot /Subtype /Widget /P 3 0 R /F 4 " + body + b" >>")
        self.annots.append(number)
        if root:
            self.roots.append(number)
        if calculated:
            self.order.append(number)
        return number

    def choice(self, name, flags, items, x, top, w=150, h=22, extra=b"", da=DA, **kw) -> int:
        self.label(x, top + h + 4, name)
        return self.field(
            b"/FT /Ch /Ff " + str(flags).encode() + b" /T " + text(name) + b" " + options(items) + b" "
            + rect(x, top, w, h) + b" " + da + b" " + extra,
            **kw,
        )

    def text(self, name, x, top, w=150, flags=0, extra=b"", h=22, **kw) -> int:
        self.label(x, top + h + 4, name)
        return self.field(
            b"/FT /Tx /Ff " + str(flags).encode() + b" /T " + text(name) + b" " + rect(x, top, w, h) + b" " + DA
            + b" " + extra,
            **kw,
        )

    def mark(self, on: bool) -> int:
        """The look of a tick box or radio button: a frame, crossed when on."""
        cross = b"3 3 m 13 13 l 3 13 m 13 3 l S\n" if on else b""
        return self.add(stream(b"0.5 w 0.5 0.5 15 15 re S\n" + cross,
                               b" /Type /XObject /Subtype /Form /BBox [0 0 16 16]"))

    def checkbox(self, name, export, x, top) -> int:
        self.label(x + 22, top + 4, name)
        on, off = self.mark(True), self.mark(False)
        return self.field(
            b"/FT /Btn /T " + text(name) + b" /V /Off /AS /Off " + rect(x, top, 16, 16)
            + f" /MK << /CA (8) >> /AP << /N << /{export} {on} 0 R /Off {off} 0 R >> >>".encode()
        )

    def radios(self, name, exports, x, top) -> int:
        """A group of radio buttons: one field, a widget for each button."""
        parent = self.add(b"")
        kids = []
        for i, export in enumerate(exports):
            self.label(x + i * 90 + 22, top + 4, f"{name}: {export}")
            on, off = self.mark(True), self.mark(False)
            kid = self.add(
                f"<< /Type /Annot /Subtype /Widget /P 3 0 R /F 4 /Parent {parent} 0 R /AS /Off ".encode()
                + rect(x + i * 90, top, 16, 16)
                + f" /MK << /CA (l) >> /AP << /N << /{export} {on} 0 R /Off {off} 0 R >> >> >>".encode()
            )
            kids.append(kid)
            self.annots.append(kid)
        self.objects[parent - 1] = (
            b"<< /FT /Btn /Ff " + str(RADIO | NO_TOGGLE_TO_OFF).encode() + b" /T " + text(name)
            + b" /V /Off /Kids [" + b" ".join(f"{k} 0 R".encode() for k in kids) + b"] >>"
        )
        self.roots.append(parent)
        return parent

    def group(self, name: str, kids: list[int], extra: bytes = b"") -> int:
        """A parent with no widget of its own: its kids' names follow its name and a dot."""
        parent = self.add(
            b"<< /T " + text(name) + b" /Kids [" + b" ".join(f"{k} 0 R".encode() for k in kids) + b"] "
            + extra + b" >>"
        )
        for kid in kids:
            body = self.objects[kid - 1]
            self.objects[kid - 1] = body[:-2] + f"/Parent {parent} 0 R >>".encode()
        self.roots.append(parent)
        return parent

    def build(self) -> bytes:
        content = f"BT /F1 14 Tf 40 800 Td ({self.title}) Tj ET\n"
        for x, y, words in self.labels:
            content += f"BT /F1 8 Tf {x} {y} Td ({words}) Tj ET\n"
        refs = lambda numbers: b" ".join(f"{n} 0 R".encode() for n in numbers)
        names = b""
        if self.library is not None:
            lib = self.add(script(self.library))
            names = f" /Names << /JavaScript << /Names [(library) {lib} 0 R] >> >>".encode()
        order = b" /CO [" + refs(self.order) + b"]" if self.order else b""
        self.objects[0] = (
            b"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [" + refs(self.roots) + b"]" + order
            + b" /DA (/Helv 11 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >>" + names + b" >>"
        )
        self.objects[1] = b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>"
        self.objects[2] = (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
            b"/Resources << /Font << /F1 5 0 R >> >> /Annots [" + refs(self.annots) + b"] >>"
        )
        self.objects[3] = stream(content.encode())
        self.objects[4] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
        return pdf(self.objects)


CITIES = ["Riyadh", "Jeddah", "Dammam"]
DEPARTMENTS = [("HR", "Human Resources"), ("IT", "Information Technology"), ("FIN", "Finance")]

plain = Form("Choices: drop-downs and lists")
plain.choice("city", COMBO, CITIES, 40, 740)
plain.choice("dept", COMBO, DEPARTMENTS, 220, 740)
plain.choice("title", COMBO | EDIT, ["Engineer", "Manager", "Analyst"], 400, 740)
plain.choice("level", 0, ["Junior", "Middle", "Senior", "Lead"], 40, 640, h=64)
plain.choice("skills", MULTI, ["Excel", "Word", "Arabic", "English"], 220, 640, h=64)
plain.choice("region", COMBO, [("C", "الوسطى"), ("W", "الغربية"), ("E", "الشرقية")], 400, 680)
# Under a parent: `emp.grade` and `emp.band` take their names from it, and
# `emp.band` its kind, its options and its look too.
grade = plain.choice("grade", COMBO, ["G1", "G2", "G3"], 40, 580, root=False)
plain.label(220, 606, "band")
band = plain.field(b"/T (band) " + rect(220, 580, 150), root=False)
plain.group("emp", [grade])
plain.group("emp2", [band], b"/FT /Ch /Ff " + str(COMBO).encode() + b" " + options(["B1", "B2", "B3"]) + b" " + DA)
# Its /DA names a font the file does not hold.
plain.choice("nofont", COMBO, ["Day", "Night"], 400, 580, da=b"/DA (/ArialMT 10 Tf 0 0 0.6 rg)")
plain.text("code", 40, 520, flags=0, extra=b"/MaxLen 4")
plain.text("iban", 220, 520, flags=COMB, extra=b"/MaxLen 6")
plain.text("joined", 400, 520, extra=b"/AA << /K " + script('AFDate_KeystrokeEx("dd/mm/yyyy");') + b" /F "
           + script('AFDate_FormatEx("dd/mm/yyyy");') + b" >>")
plain.text("fixed", 40, 460, flags=READ_ONLY, extra=b"/V (Head office) /DV (Head office)")
plain.text("needed", 220, 460, flags=REQUIRED)
plain.choice("locked", COMBO | READ_ONLY, CITIES, 400, 460, extra=b"/V (Jeddah)")
plain.checkbox("agree", "Yes", 40, 420)
plain.radios("shift", ["Morning", "Evening"], 220, 420)
# Arabic options as they are, with no stored value of their own.
plain.choice("nationality", COMBO, ["سعودي", "مصري", "أردني"], 40, 360)
(HERE / "choices-plain.pdf").write_bytes(plain.build())


# Lists whose rows are Arabic: every row is on the page at once.
lists = Form("Lists of Arabic options")
lists.choice("branch_ar", 0, [("R", "الرياض"), ("J", "جدة"), ("D", "الدمام"), ("M", "مكة المكرمة")], 40, 700, h=64)
lists.choice("langs_ar", MULTI, ["العربية", "الإنجليزية", "الفرنسية"], 220, 700, h=64)
lists.choice("level", 0, ["Junior", "Middle", "Senior", "Lead"], 400, 700, h=64)
(HERE / "choices-list-ar.pdf").write_bytes(lists.build())


# Drop-downs the form lets the person type into (/Ff Edit): a word of their
# own, or one of the options.
typed = Form("Choices that can be typed into")
typed.choice("job", COMBO | EDIT, ["Engineer", "Manager", "Analyst"], 40, 740)
typed.choice("city_ar", COMBO | EDIT, [("RUH", "الرياض"), ("JED", "جدة"), ("DMM", "الدمام")], 220, 740)
typed.choice("grade", COMBO, ["G1", "G2", "G3"], 400, 740)
typed.text("note", 40, 680)
(HERE / "choices-typed.pdf").write_bytes(typed.build())


# The same in a form with scripts: what is typed is checked when the box is
# left, not at every key, and calculated with.
typed_calc = Form("A typed choice that is checked and added up")
typed_calc.choice("days", COMBO | EDIT, ["5", "10", "15"], 40, 740, w=100,
                  extra=b"/AA << /V " + script("AFRange_Validate(true, 1, true, 30);") + b" >>")
typed_calc.text("days_twice", 160, 740, w=100, flags=READ_ONLY, calculated=True,
                extra=b"/AA << /C " + script("event.value=Number(this.getField('days').value)*2;") + b" >>")
typed_calc.text("note", 300, 740)
# Its options store a number each and show a word: typed, the word chooses
# its option, and the number is what is checked and calculated with.
typed_calc.choice("rate", COMBO | EDIT, [("100", "Standard"), ("250", "Premium")], 40, 680, w=100,
                  extra=b"/AA << /V " + script("AFRange_Validate(true, 50, true, 300);") + b" >>")
typed_calc.text("rate_twice", 160, 680, w=100, flags=READ_ONLY, calculated=True,
                extra=b"/AA << /C " + script("event.value=Number(this.getField('rate').value)*2;") + b" >>")
(HERE / "choices-typed-calc.pdf").write_bytes(typed_calc.build())


# What the fields of the second form call.
LIBRARY = """var PLAN={'B':'Basic cover','S':'Silver cover','G':'Gold cover'};
function planName(d){var f=d.getField('plan');var v=f?f.valueAsString:'';return PLAN[v]?PLAN[v]:'';}
function fees(d){var s=0;if(d.getField('express').value=='Yes')s+=25;var w=d.getField('ship').value;if(w=='Air')s+=40;if(w=='Sea')s+=10;return s;}"""

calc = Form("Choices that fill other fields in")
calc.library = LIBRARY
calc.choice("qty", COMBO, ["1", "2", "3", "4", "5"], 40, 740, w=100)
calc.choice("price", COMBO, [("100", "Standard"), ("250", "Premium")], 160, 740, w=120)
calc.text("total", 300, 740, w=100, flags=READ_ONLY, calculated=True,
          extra=b"/AA << /C " + script('AFSimple_Calculate("PRD", new Array("qty", "price"));') + b" >>")
calc.choice("plan", COMBO, [("B", "Basic"), ("S", "Silver"), ("G", "Gold")], 40, 680, w=100)
calc.text("plan_name", 160, 680, w=160, flags=READ_ONLY, calculated=True,
          extra=b"/AA << /C " + script("event.value=planName(this);") + b" >>")
# Commits as it is chosen; a number, checked and shown as one.
calc.choice("days", COMBO | COMMIT_ON_CHANGE, ["5", "10", "15", "30"], 40, 620, w=100,
            extra=b"/AA << /K " + script('AFNumber_Keystroke(0, 0, 0, 0, "", true);') + b" /V "
            + script("AFRange_Validate(true, 1, true, 30);") + b" /F "
            + script('AFNumber_Format(0, 0, 0, 0, "", true);') + b" >>")
calc.text("days_twice", 160, 620, w=100, flags=READ_ONLY, calculated=True,
          extra=b"/AA << /C " + script("event.value=Number(this.getField('days').value)*2;") + b" >>")
# Its own keystroke script: the option chosen is written into another field.
calc.choice("branch", COMBO | COMMIT_ON_CHANGE, [("RUH", "Riyadh"), ("JED", "Jeddah")], 300, 620, w=100,
            extra=b"/AA << /K " + script(
                "if(!event.willCommit){this.getField('branch_code').value=event.changeEx;}") + b" >>")
calc.text("branch_code", 420, 620, w=100)
calc.checkbox("express", "Yes", 40, 570)
calc.radios("ship", ["Air", "Sea"], 160, 570)
calc.text("fee", 400, 565, w=100, flags=READ_ONLY, calculated=True,
          extra=b"/AA << /C " + script("event.value=fees(this);") + b" >>")
# Tick boxes whose export values are numbers: Acrobat adds up the ticked ones.
calc.checkbox("extra.a", "10", 40, 520)
calc.checkbox("extra.b", "20", 160, 520)
calc.text("extras", 400, 515, w=100, flags=READ_ONLY, calculated=True,
          extra=b"/AA << /C " + script('AFSimple_Calculate("SUM", new Array("extra.a", "extra.b"));') + b" >>")
(HERE / "choices-calc.pdf").write_bytes(calc.build())
print("wrote choices-plain.pdf, choices-list-ar.pdf, choices-typed.pdf, choices-typed-calc.pdf and choices-calc.pdf")
