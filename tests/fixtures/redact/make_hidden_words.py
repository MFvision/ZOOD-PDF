"""hidden-words.pdf: a page that keeps a word in each place a word can hide.

Every word but "Keepone" and "Keeptwo" lies under one box, 50 to 450 points
across and 60 to 360 down from the top-left of the page. Redacting that box
must leave none of them anywhere in the file: not in the soft mask a colour is
painted through (how Chrome writes a title with running colours), nor in one
inside a form, a pattern, a picture's mask, a layer that is off, a comment, a
field, a link, the page's structure or its private data.

    python3 make_hidden_words.py hidden-words.pdf
"""
import sys

WIDTHS = "[" + " ".join(["500"] * 95) + "]"
FONT = "/Resources << /Font << /F1 5 0 R >> >>"
FORM = "/Type /XObject /Subtype /Form"


def stream(entries, body):
    body = body if isinstance(body, bytes) else body.encode()
    return b"<< %s /Length %d >>\nstream\n%s\nendstream" % (entries.encode(), len(body), body)


PAGE = """BT /F1 20 Tf 60 740 Td (Keepone) Tj ET
q .5 0 0 .5 60 690 cm /GM gs 0 0 1 rg 0 0 400 60 re f Q
q /Pattern cs /PT scn 60 640 200 30 re f Q
q 200 0 0 30 60 600 cm /Im1 Do Q
/Span << /MCID 0 /ActualText (Actualword) >> BDC BT /F1 20 Tf 60 570 Td (Shownword) Tj ET EMC
/OC /OC1 BDC BT /F1 20 Tf 60 540 Td (Layerword) Tj ET EMC
BT /F1 20 Tf 3 Tr 60 510 Td (Unseenword) Tj 0 Tr ET
q 1 0 0 1 60 470 cm /Fm1 Do Q
q /GF gs BT 60 440 Td (Statefont) Tj ET Q
BT /F1 20 Tf 60 380 Td (Keeptwo) Tj ET
"""

OBJECTS = {
    1: "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 20 0 R /MarkInfo << /Marked true >>"
    " /AcroForm << /Fields [32 0 R] /DR << /Font << /F1 5 0 R >> >> /DA (/F1 12 Tf 0 g) >>"
    " /OCProperties << /OCGs [40 0 R] /D << /OFF [40 0 R] >> >> >>",
    2: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    3: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /StructParents 0 /Contents 4 0 R"
    " /Annots [31 0 R 32 0 R 33 0 R]"
    " /PieceInfo << /Zz << /LastModified (D:2027) /Private (Privateword) >> >>"
    " /Resources << /Font << /F1 5 0 R >>"
    " /ExtGState << /GM 6 0 R /GF << /Font [5 0 R 20] >> >> /Pattern << /PT 8 0 R >>"
    " /XObject << /Im1 9 0 R /Fm1 11 0 R >> /Properties << /OC1 40 0 R >> >> >>",
    4: stream("", PAGE),
    5: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 /LastChar 126"
    f" /Widths {WIDTHS} >>",
    # A colour painted through letters, as Chrome draws a title with running colours.
    6: "<< /Type /ExtGState /SMask << /Type /Mask /S /Alpha /G 7 0 R >> >>",
    7: stream(
        f"{FORM} /BBox [0 0 400 60] /Group << /S /Transparency /CS /DeviceGray >> {FONT}",
        "BT /F1 40 Tf 0 10 Td (Maskword) Tj ET",
    ),
    8: stream(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 30]"
        f" /XStep 100 /YStep 30 /Matrix [1 0 0 1 60 640] {FONT}",
        "BT /F1 16 Tf 2 8 Td (Tileword) Tj ET",
    ),
    9: stream(
        "/Type /XObject /Subtype /Image /Width 20 /Height 3 /ColorSpace /DeviceGray"
        " /BitsPerComponent 8 /SMask 10 0 R",
        b"\x20" * 60,
    ),
    10: stream(
        "/Type /XObject /Subtype /Image /Width 20 /Height 3 /ColorSpace /DeviceGray"
        " /BitsPerComponent 8",
        b"imagemaskwordimagema" * 3,
    ),
    # The same inside a form, its mask's letters in a form of their own.
    11: stream(
        f"{FORM} /BBox [0 0 300 30] /Resources << /ExtGState << /GM 12 0 R >> >>",
        "/GM gs 1 0 0 rg 0 0 300 30 re f",
    ),
    12: "<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 13 0 R >> >>",
    13: stream(
        f"{FORM} /BBox [0 0 300 30] /Group << /S /Transparency /CS /DeviceGray >>"
        " /Resources << /XObject << /Fx 14 0 R >> >>",
        "/Fx Do",
    ),
    14: stream(f"{FORM} /BBox [0 0 300 30] {FONT}", "1 g BT /F1 20 Tf 0 8 Td (Deepword) Tj ET"),
    20: "<< /Type /StructTreeRoot /K 21 0 R /ParentTree << /Nums [0 [21 0 R]] >> >>",
    21: "<< /Type /StructElem /S /P /P 20 0 R /Pg 3 0 R /K 0 /ActualText (Structword)"
    " /Alt (Altword) /T (Titleword) >>",
    31: "<< /Type /Annot /Subtype /FreeText /Rect [300 560 400 590] /Contents (Annotword)"
    " /DA (/F1 12 Tf 0 g) /P 3 0 R >>",
    32: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (fieldone) /V (Fieldword)"
    " /Rect [300 520 400 550] /DA (/F1 12 Tf 0 g) /P 3 0 R /F 4 >>",
    33: "<< /Type /Annot /Subtype /Link /Rect [300 480 400 510]"
    " /A << /S /URI /URI (https://linkword.example/) >> /P 3 0 R >>",
    40: "<< /Type /OCG /Name (Layer) >>",
}


def main(path):
    out = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"
    at = {}
    for number, body in sorted(OBJECTS.items()):
        at[number] = len(out)
        body = body if isinstance(body, bytes) else body.encode()
        out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    index, size = len(out), max(OBJECTS) + 1
    out += b"xref\n0 %d\n" % size
    for number in range(size):
        out += b"%010d 00000 n \n" % at[number] if number in at else b"0000000000 65535 f \n"
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (size, index)
    with open(path, "wb") as file:
        file.write(out)


if __name__ == "__main__":
    main(sys.argv[1])
