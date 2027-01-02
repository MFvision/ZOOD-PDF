#!/usr/bin/env python3
"""drawn-bold.pdf (tests/fixtures/edit).

Made up: nothing in it is real. Bold words in variable fonts, as LibreOffice prints them: it draws every letter of them
itself (a Type 3 font) and calls the font by the name of the regular weight. Page 1 has Cairo, plain with a bold part, in
English and in Arabic; page 2 a title in Noto Naskh Arabic, all bold, with no plain letter of it on the page.

    python3 make_drawn_bold.py <folder>     (python-docx, LibreOffice; the two fonts are packages/ui/public/fonts)
"""
import os
import shutil
import subprocess
import sys

import docx
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, '../../../packages/ui/public/fonts')
EN = [('The meeting is on ', False), ('Monday morning', True), (' in the large hall', False)]
AR = [('الاجتماع يوم ', False), ('الاثنين صباحا', True), (' في القاعة الكبيرة', False)]
TITLE = [('محضر اجتماع الإدارة', True)]


def write(paper, font, parts, arabic, size):
    line = paper.add_paragraph()
    if arabic:
        line._p.get_or_add_pPr().append(OxmlElement('w:bidi'))
    for text, bold in parts:
        run = line.add_run(text)
        run.font.size, run.bold = Pt(size), bold
        look = run._r.get_or_add_rPr()
        fonts = OxmlElement('w:rFonts')
        for kind in ('ascii', 'hAnsi', 'cs'):
            fonts.set(qn('w:' + kind), font)
        look.insert(0, fonts)
        if bold:
            look.append(OxmlElement('w:bCs'))
        large = OxmlElement('w:szCs')
        large.set(qn('w:val'), str(size * 2))
        look.append(large)
        if arabic:
            look.append(OxmlElement('w:rtl'))


work = sys.argv[1]
os.makedirs(os.path.join(work, '.fonts'), exist_ok=True)
for name in ('Cairo-Variable.ttf', 'NotoNaskhArabic-Variable.ttf'):
    shutil.copy(os.path.join(FONTS, name), os.path.join(work, '.fonts'))
paper = docx.Document()
write(paper, 'Cairo', EN, False, 14)
write(paper, 'Cairo', AR, True, 14)
paper.add_page_break()
write(paper, 'Noto Naskh Arabic', TITLE, True, 20)
paper.save(os.path.join(work, 'drawn-bold.docx'))
subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', 'drawn-bold.docx'], cwd=work, check=True, env={**os.environ, 'HOME': os.path.abspath(work)})
shutil.copy(os.path.join(work, 'drawn-bold.pdf'), HERE)
