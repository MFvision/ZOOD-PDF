#!/usr/bin/env python3
"""drawn-weights.pdf (tests/fixtures/edit).

Made up: nothing in it is real. One line of Cairo as LibreOffice prints it, with a plain, a light and a bold part. All but the
plain one are letters it draws itself, each in a font called by the name of the regular weight.

    python3 make_drawn_weights.py <folder>     (LibreOffice; the font is in tests/fonts)
"""
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, '../../fonts')
work = os.path.abspath(sys.argv[1])
os.makedirs(os.path.join(work, '.fonts'), exist_ok=True)

PARTS = [('The meeting is ', 'normal'), ('usually ', '200'), ('held on ', 'normal'), ('Monday morning', 'bold')]
shutil.copy(os.path.join(FONTS, 'Cairo-Variable.ttf'), os.path.join(work, '.fonts'))
looks = ''.join(
    f'<style:style style:name="T{k}" style:family="text"><style:text-properties style:font-name="Cairo" '
    f'fo:font-size="14pt" fo:font-weight="{weight}"/></style:style>'
    for k, (_, weight) in enumerate(PARTS)
)
words = ''.join(f'<text:span text:style-name="T{k}">{text}</text:span>' for k, (text, _) in enumerate(PARTS))
with open(os.path.join(work, 'drawn-weights.fodt'), 'w', encoding='utf-8') as out:
    out.write(
        '<?xml version="1.0" encoding="UTF-8"?><office:document '
        'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
        'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" '
        'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
        'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" '
        'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" '
        'office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text">'
        '<office:font-face-decls><style:font-face style:name="Cairo" svg:font-family="Cairo"/></office:font-face-decls>'
        f'<office:automatic-styles>{looks}</office:automatic-styles>'
        f'<office:body><office:text><text:p>{words}</text:p></office:text></office:body></office:document>'
    )
subprocess.run(
    ['soffice', '--headless', '--convert-to', 'pdf', 'drawn-weights.fodt'],
    cwd=work, check=True, env={**os.environ, 'HOME': work},
)
shutil.copy(os.path.join(work, 'drawn-weights.pdf'), HERE)
