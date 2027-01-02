#!/usr/bin/env python3
"""Makes `own-font-choice.pdf`: a form with a drop-down whose font, the form's
own, holds only the letters the form came with (the Arabic of its page), and
whose options are in other letters. An option picked there was drawn by
nothing (2027-01-02).

It is the corpus's form with the question «الجنسية» made a drop-down. The
e-mail's answer is set in the middle, and its frame is given no width, which
is then 1. Needs pypdf:

  python3 tests/fixtures/forms/make_own_font_choice.py
"""
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, NameObject, NumberObject, TextStringObject

HERE = Path(__file__).resolve().parent
FORM = HERE.parents[1] / "corpus/arabic/generated/acroform-pdflib-arabic-fields.pdf"
COMBO = 1 << 17

writer = PdfWriter(clone_from=PdfReader(FORM))
for ref in writer.root_object["/AcroForm"]["/Fields"]:
    field = ref.get_object()
    if field.get("/T") == "البريد الإلكتروني":
        for kid in field["/Kids"]:
            kid.get_object()[NameObject("/Q")] = NumberObject(1)
            kid.get_object().pop("/BS", None)
    if field.get("/T") != "الجنسية":
        continue
    field[NameObject("/FT")] = NameObject("/Ch")
    field[NameObject("/Ff")] = NumberObject(COMBO)
    field[NameObject("/Opt")] = ArrayObject(TextStringObject(o) for o in ("Saudi", "Jordanian"))
    field.pop("/V", None)
writer.write(HERE / "own-font-choice.pdf")
