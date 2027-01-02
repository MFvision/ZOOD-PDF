#!/usr/bin/env python3
"""A form with one of every kind of field, as it comes from someone else:
what Prepare form must be able to delete, give back and link. No real data.

  own-fields.pdf   text fields (one worked out from another, with a tooltip
                   and a length; one named in Arabic; two below a parent), a
                   drop-down that stores other values than it shows, three
                   tick boxes (the last with a value of its own), a question
                   of two radio buttons with an answer and one without

Written by hand, byte by byte, so nothing else decides what is in it:

  python3 tests/fixtures/forms/make_own_fields.py
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent
RADIO = (1 << 15) | (1 << 14)
COMBO = 1 << 17


def pdf(objects: dict[int, bytes]) -> bytes:
    out = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = {}
    for number in sorted(objects):
        offsets[number] = len(out)
        out += f"{number} 0 obj\n".encode() + objects[number] + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for number in sorted(objects):
        out += f"{offsets[number]:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def stream(data: bytes, extra: bytes = b"") -> bytes:
    return b"<< /Length " + str(len(data)).encode() + extra + b" >>\nstream\n" + data + b"\nendstream"


def picture(w: int, h: int, data: bytes) -> bytes:
    return stream(data, f" /Type /XObject /Subtype /Form /BBox [0 0 {w} {h}] ".encode() + b"/Resources << /Font << /Helv 5 0 R >> >>")


def utf16(text: str) -> bytes:
    return b"<" + ("\ufeff" + text).encode("utf-16-be").hex().upper().encode() + b">"


objects: dict[int, bytes] = {}


def add(body: bytes) -> int:
    number = max(objects, default=5) + 1
    objects[number] = body
    return number


annots: list[int] = []
fields: list[int] = []
labels: list[bytes] = []


def label(y: int, text: str) -> None:
    labels.append(f"BT /F1 11 Tf 72 {y + 5} Td ({text}) Tj ET\n".encode())


def box(y: int, w: int, h: int, x: int = 220) -> bytes:
    return f"/Type /Annot /Subtype /Widget /P 3 0 R /F 4 /Rect [{x} {y} {x + w} {y + h}] /MK << /BC [0.4 0.4 0.4] >> /BS << /W 1 /S /S >>".encode()


FRAME = b"0.4 0.4 0.4 RG 0.5 0.5 %d %d re S\n"


def text(y: int, name: bytes, value: bytes, shown: str, extra: bytes = b"", parent: bytes = b"") -> int:
    look = add(picture(200, 20, FRAME % (199, 19) + b"/Tx BMC BT /Helv 12 Tf 0 g 3 6 Td (" + shown.encode() + b") Tj ET EMC\n"))
    number = add(b"<< " + box(y, 200, 20) + b" /FT /Tx /T " + name + b" /V " + value + b" /DV " + value +
                 b" /DA (/Helv 12 Tf 0 g) /AP << /N " + f"{look} 0 R".encode() + b" >> " + extra + parent + b" >>")
    annots.append(number)
    return number


def button(y: int, on: bytes, chosen: bool, mark: bytes, x: int = 220, field: bytes = b"") -> int:
    yes = add(picture(16, 16, FRAME % (15, 15) + mark))
    no = add(picture(16, 16, FRAME % (15, 15)))
    number = add(b"<< " + box(y, 16, 16, x) + b" /AS /" + (on if chosen else b"Off") + b" /AP << /N << /" + on + f" {yes} 0 R /Off {no} 0 R >> >> ".encode() + field + b" >>")
    annots.append(number)
    return number


TICK = b"1.5 w 0 g 3 8 m 7 3 l 13 13 l S\n"
DOT = b"0 g 5 5 6 6 re f\n"

label(740, "Quantity")
fields.append(text(740, b"(Quantity)", b"(5)", "5"))
label(700, "Total")
total = text(700, b"(Total)", b"(5)", "5", b'/TU (The sum of all) /MaxLen 40 /AA << /C << /S /JavaScript /JS (AFSimple_Calculate\\("SUM", new Array\\("Quantity"\\)\\);) >> >>')
fields.append(total)
label(660, "City")
fields.append(text(660, b"(City)", b"(Riyadh)", "Riyadh", b"/TU (Where you live)"))
label(620, "Town")
fields.append(text(620, b"(Town)", b"(Jeddah)", "Jeddah"))
label(580, "Department")
fields.append(text(580, utf16("القسم"), b"(HR)", "HR"))
label(540, "Size")
look = add(picture(200, 20, FRAME % (199, 19) + b"/Tx BMC BT /Helv 12 Tf 0 g 3 6 Td (Large) Tj ET EMC\n"))
size = add(b"<< " + box(540, 200, 20) + f" /FT /Ch /Ff {COMBO} /T (Size) /TU (Your size) /Opt [[(S) (Small)] [(L) (Large)]] /V (L) /DV (L) /DA (/Helv 12 Tf 0 g) /AP << /N {look} 0 R >> >>".encode())
annots.append(size)
fields.append(size)
label(500, "Agree")
fields.append(button(500, b"Yes", True, TICK, field=b"/FT /Btn /T (Agree) /TU (I agree) /V /Yes"))
label(470, "News")
fields.append(button(470, b"Yes", False, TICK, field=b"/FT /Btn /T (News) /V /Off"))
label(440, "Other")
fields.append(button(440, b"Other", False, TICK, field=b"/FT /Btn /T (Other) /V /Off"))
for y, name, chosen, states in ((400, "Pay", b"card", (b"cash", b"card")), (370, "Colour", b"Off", (b"red", b"blue"))):
    label(y, name)
    parent = max(objects) + 2 * 3 + 1
    kids = [button(y, state, state == chosen, DOT, 220 + 40 * i, b"/Parent %d 0 R" % parent) for i, state in enumerate(states)]
    made = add(f"<< /FT /Btn /Ff {RADIO} /T ({name}) /V /".encode() + chosen + b" /Kids [" + b" ".join(b"%d 0 R" % k for k in kids) + b"] >>")
    assert made == parent
    fields.append(made)
person = max(objects) + 2 * 2 + 1
kids = []
for y, name, value in ((330, "first", "Sara"), (290, "last", "Ali")):
    label(y, f"Person, {name}")
    kids.append(text(y, f"({name})".encode(), f"({value})".encode(), value, parent=b"/Parent %d 0 R" % person))
assert add(b"<< /T (person) /Kids [" + b" ".join(b"%d 0 R" % k for k in kids) + b"] >>") == person
fields.append(person)

refs = lambda numbers: b"[" + b" ".join(b"%d 0 R" % n for n in numbers) + b"]"  # noqa: E731
objects[1] = (b"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields " + refs(fields) + b" /CO [%d 0 R]" % total +
              b" /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>")
objects[2] = b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>"
objects[3] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
              b"/Resources << /Font << /F1 5 0 R >> >> /Annots " + refs(annots) + b" >>")
objects[4] = stream(b"".join(labels))
objects[5] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
(HERE / "own-fields.pdf").write_bytes(pdf(objects))
