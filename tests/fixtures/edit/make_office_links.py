#!/usr/bin/env python3
"""office-links.pdf (tests/fixtures/edit).

Made up: nothing in it is real, and every link goes to example.com. Links as LibreOffice prints them: the place to press
of a link's first row reaches to the edge of the paper's text, and that of a later row up to the row above it. In
English a link over two rows, a list of links, a link alone in its row, a note's mark that is a link, and a row that is
nearly full; in Arabic a link over two rows, and one in the second row of a table's cell.

    python3 make_office_links.py <folder>     (LibreOffice; the fonts are in tests/fonts)
"""
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, '../../fonts')
work = os.path.abspath(sys.argv[1])
os.makedirs(os.path.join(work, '.fonts'), exist_ok=True)
for name in ('Inter-Variable.ttf', 'Amiri-Regular.ttf'):
    shutil.copy(os.path.join(FONTS, name), os.path.join(work, '.fonts'))


def link(key, words):
    return f'<a href="https://example.com/{key}">{words}</a>'


HTML = f'''<!doctype html><html><head><meta charset="utf-8"><style>
@page {{ size: 595pt 842pt; margin: 20mm }}
body, p, li, td {{ font-family: Inter; font-size: 11pt; line-height: 1.6 }} p {{ margin: 0 0 10pt }}
.ar, .ar p, .ar td {{ font-family: Amiri; font-size: 13pt; line-height: 1.25; text-align: right }} a {{ color: #1f4e9c }}
td {{ border: 1px solid #666; padding: 3pt 6pt }}</style></head><body>
<p>The committee asks every branch to study
{link('rows', 'the revised schedule of quarterly safety inspections for warehouses')} and to answer within ten days.</p>
<ul><li>{link('hours', 'Opening hours')}</li><li>{link('branches', 'Branch addresses')}</li></ul>
<p>{link('alone', 'handbook')}</p>
<p>More is said in the March report{link('note', '[7]')} and in the yearly letter.</p>
<p>Guidelines for new staff are kept on the shared drive, and the latest copy is in our {link('full', 'handbook')}</p>
<div class="ar" dir="rtl">
<p dir="rtl">تطلب اللجنة من كل فرع في المملكة العربية السعودية أن يدرس
{link('ar-rows', 'الجدول المعدل لجولات فحص السلامة الفصلية في المستودعات')} والرد خلال عشرة أيام.</p>
<table dir="rtl"><tr><td width="90">نموذج الطلب</td><td width="90">طلب إجازة، انظر {link('cell', 'الملاحظات')}</td></tr></table>
</div></body></html>'''
with open(os.path.join(work, 'office-links.html'), 'w', encoding='utf-8') as out:
    out.write(HTML)
subprocess.run(
    ['soffice', '--headless', '--convert-to', 'pdf:writer_web_pdf_Export', 'office-links.html'],
    cwd=work, check=True, env={**os.environ, 'HOME': work},
)
shutil.copy(os.path.join(work, 'office-links.pdf'), HERE)
