#!/usr/bin/env python3
"""Two small forms for what Prepare form must say rather than do:

  scripts-not-run.pdf  a text field whose calculation, and a document open
                       action, are JavaScript outside the subset Warraq runs
  xfa-static.pdf       a static XFA form: an XFA packet beside a real AcroForm
  rating-own-scripts.pdf  a review form that fills itself in with its own
                       functions, as HR forms do: two ratings, each with a
                       label and a weighted score, a total, and a notes box

Written by hand, byte by byte, so nothing else decides what is in them:

  python3 tests/fixtures/forms/make_scripts.py
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent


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


PAGE_TEXT = b"BT /F1 14 Tf 72 760 Td (Amount) Tj ET\n0.5 w 72 700 m 300 700 l S\n"

# 1: catalog, 2: pages, 3: page, 4: content, 5: font, 6: field, 7: open action
scripts = pdf([
    b"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] /DA (/Helv 12 Tf 0 g) >> "
    b"/OpenAction 7 0 R >>",
    b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
    b"/Resources << /Font << /F1 5 0 R >> >> /Annots [6 0 R] >>",
    stream(PAGE_TEXT),
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    b"<< /Type /Annot /Subtype /Widget /FT /Tx /T (Amount) /Rect [72 702 300 724] /P 3 0 R /F 4 "
    b"/DA (/Helv 12 Tf 0 g) /AA << /C << /S /JavaScript /JS (event.value = util.printd\\('yyyy', new Date\\(\\)\\);) >> "
    b"/F << /S /JavaScript /JS (AFNumber_Format\\(2, 0, 0, 0, \"\", true\\);) >> >> >>",
    b"<< /S /JavaScript /JS (app.alert\\('Hello from the file'\\);) >>",
])
(HERE / "scripts-not-run.pdf").write_bytes(scripts)

XFA = (b'<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template xmlns="http://www.xfa.org/schema/xfa-template/3.3/">'
       b'<subform name="form1" layout="position"><field name="Amount"/></subform></template></xdp:xdp>')

# 1: catalog, 2: pages, 3: page, 4: content, 5: font, 6: field, 7: XFA stream
xfa = pdf([
    b"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] /DA (/Helv 12 Tf 0 g) /XFA 7 0 R >> >>",
    b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
    b"/Resources << /Font << /F1 5 0 R >> >> /Annots [6 0 R] >>",
    stream(PAGE_TEXT),
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    b"<< /Type /Annot /Subtype /Widget /FT /Tx /T (Amount) /Rect [72 702 300 724] /P 3 0 R /F 4 "
    b"/DA (/Helv 12 Tf 0 g) >>",
    stream(XFA),
])
(HERE / "xfa-static.pdf").write_bytes(xfa)


def text(value: str) -> bytes:
    """A PDF text string: UTF-16BE with its mark, in hex, so Arabic survives."""
    return b"<" + ("﻿" + value).encode("utf-16-be").hex().upper().encode() + b">"


def script(source: str) -> bytes:
    return b"<< /S /JavaScript /JS " + text(source) + b" >>"


# What the form's fields call: the labels of the five ratings, the weight of
# each row, and the two functions every calculation goes through.
LIBRARY = """var RL=['','ضعيف','مقبول','جيد','جيد جداً','ممتاز'];
var RW=[0,60,40];
function rv(d,i){var f=d.getField('rate_'+i);return f?f.valueAsString:'';}
function rt(d){var s=0,n=0;for(var i=1;i<=2;i++){var v=rv(d,i);if(v!=''&&!isNaN(v)){s+=Number(v)*RW[i]/100;n++;}}return n==2?s:null;}"""


def rating(row: int, top: int) -> list[bytes]:
    """One row: the rating (a list of 1 to 5), its label, its weighted score."""
    return [
        f"<< /Type /Annot /Subtype /Widget /FT /Ch /Ff 131072 /T (rate_{row}) /Opt [(1) (2) (3) (4) (5)] "
        f"/Rect [72 {top} 132 {top + 22}] /P 3 0 R /F 4 /DA (/Helv 12 Tf 0 g) >>".encode(),
        f"<< /Type /Annot /Subtype /Widget /FT /Tx /Ff 1 /Q 2 /T (label_{row}) "
        f"/Rect [150 {top} 330 {top + 22}] /P 3 0 R /F 4 /DA (/Helv 12 Tf 0 g) /AA << /C ".encode()
        + script(f"var v=rv(this,{row});event.value=(v==''||isNaN(v))?'':RL[Number(v)];") + b" >> >>",
        f"<< /Type /Annot /Subtype /Widget /FT /Tx /Ff 1 /T (score_{row}) "
        f"/Rect [350 {top} 430 {top + 22}] /P 3 0 R /F 4 /DA (/Helv 12 Tf 0 g) /AA << /C ".encode()
        + script(f"var v=rv(this,{row});event.value=(v==''||isNaN(v))?'':(Number(v)*RW[{row}]/100).toFixed(2);")
        + b" >> >>",
    ]


# 1: catalog, 2: pages, 3: page, 4: content, 5: font, 6-8: row 1, 9-11: row 2,
# 12: total, 13: percent, 14: notes, 15: the document's script
rating_form = pdf([
    b"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R 7 0 R 8 0 R 9 0 R 10 0 R 11 0 R 12 0 R 13 0 R 14 0 R] "
    b"/CO [7 0 R 8 0 R 10 0 R 11 0 R 12 0 R 13 0 R] /DA (/Helv 12 Tf 0 g) "
    b"/DR << /Font << /Helv 5 0 R >> >> >> "
    b"/Names << /JavaScript << /Names [(rating) 15 0 R] >> >> >>",
    b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
    b"/Resources << /Font << /F1 5 0 R >> >> "
    b"/Annots [6 0 R 7 0 R 8 0 R 9 0 R 10 0 R 11 0 R 12 0 R 13 0 R 14 0 R] >>",
    stream(b"BT /F1 14 Tf 72 780 Td (Review: rating, label, score) Tj ET\n"
           b"BT /F1 12 Tf 72 652 Td (Total) Tj ET\nBT /F1 12 Tf 72 590 Td (Notes) Tj ET\n"),
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    *rating(1, 730),
    *rating(2, 700),
    b"<< /Type /Annot /Subtype /Widget /FT /Tx /Ff 1 /T (total) /Rect [150 645 230 667] /P 3 0 R /F 4 "
    b"/DA (/Helv 12 Tf 0 g) /AA << /C " + script("var t=rt(this);event.value=t==null?'':t.toFixed(2);") + b" >> >>",
    b"<< /Type /Annot /Subtype /Widget /FT /Tx /Ff 1 /T (percent) /Rect [250 645 330 667] /P 3 0 R /F 4 "
    b"/DA (/Helv 12 Tf 0 g) /AA << /C "
    + script("var t=rt(this);event.value=t==null?'':Math.round(t/5*100)+'%';") + b" >> >>",
    b"<< /Type /Annot /Subtype /Widget /FT /Tx /Ff 4096 /Q 2 /T (notes) /Rect [72 500 430 580] /P 3 0 R /F 4 "
    b"/DA (/Helv 12 Tf 0 g) >>",
    script(LIBRARY),
])
(HERE / "rating-own-scripts.pdf").write_bytes(rating_form)
print("wrote scripts-not-run.pdf, xfa-static.pdf and rating-own-scripts.pdf")
