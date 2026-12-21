#!/usr/bin/env python3
"""A review row already filled in, as an HR form comes back from another editor. No real data.

  rating-filled-row.pdf  one row of a review form: the page's own labels
                         "Manager score", "Category" and "Weighted
                         contribution" on one line, and beside each a field
                         another editor has filled and drawn: a drop-down
                         (rate_1, 1 to 5, set to 5), and two read-only fields
                         its scripts fill (cat_1 "Exceptional", contrib_1
                         "0.50"), each with the appearance stream that shows
                         its value. Below it, a plain paragraph of page text.

Found on the owner's PC (2026-12-21): in Edit text, a click on such a
drop-down opened the paragraph editor on "Manager score 5 Category
Exceptional Contribution 0.50", the fields' drawn values read as page text.

Written by hand, byte by byte, so nothing else decides what is in it:

  python3 tests/fixtures/forms/make_filled_row.py
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent

COMBO = 1 << 17
READ_ONLY = 1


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


def look(value: str, width: int) -> bytes:
    """A field's appearance as editors write it: its value in Helvetica 12."""
    body = f"/Tx BMC q BT /Helv 12 Tf 0 g 2 6 Td ({value}) Tj ET Q EMC\n".encode()
    return stream(body, f" /Type /XObject /Subtype /Form /BBox [0 0 {width} 22] "
                        "/Resources << /Font << /Helv 5 0 R >> >>".encode())


# The row sits on one line, labels and fields side by side, as on the form.
TOP = 700
FIELDS = [
    # name, type, flags, x, width, value, extra
    ("rate_1", "Ch", COMBO, 150, 40, "5", "/Opt [(1) (2) (3) (4) (5)]"),
    ("cat_1", "Tx", READ_ONLY, 250, 90, "Exceptional", ""),
    ("contrib_1", "Tx", READ_ONLY, 490, 50, "0.50", ""),
]

content = (
    f"BT /F1 12 Tf 72 {TOP + 6} Td (Manager score) Tj ET\n"
    f"BT /F1 12 Tf 195 {TOP + 6} Td (Category) Tj ET\n"
    f"BT /F1 12 Tf 345 {TOP + 6} Td (Weighted contribution) Tj ET\n"
    "BT /F1 12 Tf 72 600 Td (The review is read by the manager and kept on file.) Tj ET\n"
).encode()

# 1: catalog, 2: pages, 3: page, 4: content, 5: font, then a widget and its look for each field
objects: list[bytes] = [b"", b"", b"", stream(content),
                        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"]
widgets = []
for name, kind, flags, x, width, value, extra in FIELDS:
    widget = len(objects) + 1
    appearance = widget + 1
    objects.append(
        f"<< /Type /Annot /Subtype /Widget /P 3 0 R /F 4 /FT /{kind} /Ff {flags} /T ({name}) "
        f"/V ({value}) {extra} /Rect [{x} {TOP} {x + width} {TOP + 22}] /DA (/Helv 12 Tf 0 g) "
        f"/AP << /N {appearance} 0 R >> >>".encode()
    )
    objects.append(look(value, width))
    widgets.append(widget)

refs = " ".join(f"{w} 0 R" for w in widgets)
objects[0] = (f"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [{refs}] "
              "/DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>").encode()
objects[1] = b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>"
objects[2] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
              b"/Resources << /Font << /F1 5 0 R >> >> /Annots [" + refs.encode() + b"] >>")

(HERE / "rating-filled-row.pdf").write_bytes(pdf(objects))
print("wrote rating-filled-row.pdf")
