#!/usr/bin/env python3
"""One made-up file with everything a reader has to cope with at once, for
apps/web/e2e/reader-basics.spec.ts. Built from two corpus files (Arabic prose
of three pages, and a mixed Arabic and English invoice), so the text and its
truth are the corpus's. Needs pypdf. Run from the repository root:
python3 tests/fixtures/reader/make.py

  page 1  Arabic prose, upright. Two links near its top-left corner:
          at (40..140, 790..820) to page 5 of this file,
          at (160..260, 790..820) to https://example.org/reader
  page 2  Arabic prose, /Rotate 90
  page 3  Arabic prose, /Rotate 180
  page 4  the mixed invoice, on a wide sheet (its box grown to 900 x 842)
  page 5  Arabic prose page 1 again, /Rotate 270
  page 6  the invoice cropped to a small sheet (420 x 300, its top)
  outline الفصل الأول -> page 1 (with a child الصفحة المدوّرة -> page 2),
          الفاتورة -> page 4, الصفحة الأخيرة -> page 6
"""
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, FloatObject, NameObject, NumberObject, TextStringObject

HERE = Path(__file__).resolve().parent
CORPUS = HERE.parent.parent / "corpus" / "arabic" / "generated"

prose = PdfReader(CORPUS / "chrome-notonaskh-justified-3pages.pdf")
invoice = PdfReader(CORPUS / "chrome-cairo-mixed-invoice.pdf")

out = PdfWriter()
for source in (prose.pages[0], prose.pages[1], prose.pages[2], invoice.pages[0], prose.pages[0], invoice.pages[0]):
    out.add_page(source)

out.pages[1].rotate(90)
out.pages[2].rotate(180)
out.pages[4].rotate(270)
for box in ("/MediaBox", "/CropBox"):
    out.pages[3][NameObject(box)] = ArrayObject([FloatObject(v) for v in (-150, 0, 750, 842)])
    out.pages[5][NameObject(box)] = ArrayObject([FloatObject(v) for v in (100, 542, 520, 842)])



def link(rect, **where):
    """A link over `rect`, with no border drawn."""
    return DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Annot"),
            NameObject("/Subtype"): NameObject("/Link"),
            NameObject("/Rect"): ArrayObject([FloatObject(v) for v in rect]),
            NameObject("/Border"): ArrayObject([NumberObject(0), NumberObject(0), NumberObject(0)]),
            **{NameObject(key): value for key, value in where.items()},
        }
    )


# The destination names the page itself (pypdf's own Link writes its number, which only a link to another file may).
to_page_5 = ArrayObject([out.pages[4].indirect_reference, NameObject("/Fit")])
annots = ArrayObject([out._add_object(link((40, 790, 140, 820), **{"/Dest": to_page_5}))])
to_web = DictionaryObject({NameObject("/S"): NameObject("/URI"), NameObject("/URI"): TextStringObject("https://example.org/reader")})
annots.append(out._add_object(link((160, 790, 260, 820), **{"/A": to_web})))
out.pages[0][NameObject("/Annots")] = annots

first = out.add_outline_item("الفصل الأول", 0)
out.add_outline_item("الصفحة المدوّرة", 1, parent=first)
out.add_outline_item("الفاتورة", 3)
out.add_outline_item("الصفحة الأخيرة", 5)
out.add_metadata({"/Title": "ملف القارئ", "/Producer": "tests/fixtures/reader/make.py", "/CreationDate": "D:20261221000000Z"})

target = HERE / "reader.pdf"
out.write(target)
print(target.name, target.stat().st_size, "bytes")
