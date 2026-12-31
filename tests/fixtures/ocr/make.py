"""The small scans `apps/web/e2e/ocr.spec.ts` reads, with invented text:

    python3 make.py        (Pillow with raqm, numpy)

english.pdf   one page of English print and one line of Arabic with an English name
turned.pdf    the same Arabic page upside down, the English one on its left side and on its right
stamped.pdf   an English scan with "Scanned with CamScanner" as real text under it
numbers.pdf   Arabic with Arabic-Indic numbers, and Latin ones, at 200 dpi
faint.pdf     English print of grey 190 on grey 235, then a page of pencil strokes and no words
"""
import io, os, zlib
import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, '../../fonts/static/')
W, H = 1654, 2339  # A4 at 200 dpi
ENGLISH = ['Delivery certificate', 'This confirms that the garden tools', 'were received in good order at the store', 'and counted by the evening team', 'Order number 4518 of 12/03/2026', 'Signed by the store manager']
ARABIC = ['شهادة استلام', 'نفيد بأن أدوات الحديقة وصلت كاملة', 'وتم عدها في المستودع مساء اليوم', 'رقم الطلب 4518 بتاريخ 12/03/2026', 'مدير المستودع']
NUMBERS = ['سند استلام مبلغ', 'رقم الطلب ٤٥١٨ بتاريخ ١٥/٠٣/٢٠٢٦', 'المبلغ المستحق ١٢٬٧٥٠٫٦٥ ريال', 'رقم الجوال ٠٥٠١٢٣٤٥٦٧', 'رقم الهوية ١٠٨٩٦٤٣٢٥٧', 'رقم الفاتورة 4518 بتاريخ 12/03/2026']
MIXED = 'المورد Green Valley Trading Company'


def page(lines, ink=0, paper=255):
    im = Image.new('L', (W, H), paper)
    d = ImageDraw.Draw(im)
    for k, line in enumerate(lines):
        y = 220 + 120 * k
        if any('\u0600' <= c <= '\u06ff' for c in line):
            d.text((W - 190, y), line, font=ImageFont.truetype(FONTS + 'NotoNaskhArabic-Regular-static.ttf', 42), fill=ink, direction='rtl', anchor='ra')
        else:
            d.text((190, y), line, font=ImageFont.truetype(FONTS + 'Inter-Regular-static.ttf', 37), fill=ink)
    return im


def picture(im, grey):
    if grey:
        b = io.BytesIO()
        im.save(b, 'JPEG', quality=30)
        return b.getvalue(), '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode'
    bits = np.packbits(np.asarray(im) >= 128, axis=1)
    return zlib.compress(bits.tobytes(), 9), '/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode'


def write(name, pages, stamp=None, grey=False):
    objects = [b'<< /Type /Catalog /Pages 2 0 R >>', b'']
    kids = []
    objects.append(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
    for im in pages:
        w, h = (595, 842) if im.size[1] > im.size[0] else (842, 595)
        data, how = picture(im, grey)
        objects.append(f'<< /Type /XObject /Subtype /Image /Width {im.size[0]} /Height {im.size[1]} {how} /Length {len(data)} >>\nstream\n'.encode() + data + b'\nendstream')
        scan = len(objects)
        draw = f'q {w} 0 0 {h} 0 0 cm /Im0 Do Q'
        if stamp:
            draw += f' BT /F1 9 Tf 20 14 Td ({stamp}) Tj ET'
        objects.append(f'<< /Length {len(draw)} >>\nstream\n{draw}\nendstream'.encode())
        objects.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Resources << /XObject << /Im0 {scan} 0 R >> /Font << /F1 3 0 R >> >> /Contents {len(objects)} 0 R >>'.encode())
        kids.append(f'{len(objects)} 0 R')
    objects[1] = f'<< /Type /Pages /Kids [{" ".join(kids)}] /Count {len(kids)} >>'.encode()
    out = bytearray(b'%PDF-1.7\n')
    at = []
    for k, body in enumerate(objects):
        at.append(len(out))
        out += f'{k + 1} 0 obj\n'.encode() + body + b'\nendobj\n'
    xref = len(out)
    out += f'xref\n0 {len(objects) + 1}\n0000000000 65535 f \n'.encode() + b''.join(f'{o:010} 00000 n \n'.encode() for o in at)
    out += f'trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
    open(os.path.join(HERE, name), 'wb').write(out)


def noisy(im):
    rng = np.random.default_rng(3)
    return Image.fromarray(np.clip(np.asarray(im).astype(np.float32) + rng.normal(0, 6, (im.size[1], im.size[0])), 0, 255).astype(np.uint8))


def strokes():
    im = Image.new('L', (W, H), 235)
    d = ImageDraw.Draw(im)
    for k in range(7):
        d.line([(200 + 170 * k, 400), (260 + 150 * k, 1500 + 60 * k)], fill=150, width=3)
    return im


english, arabic = page(ENGLISH), page(ARABIC)
write('english.pdf', [page(ENGLISH + [MIXED])])
write('turned.pdf', [arabic.rotate(180), english.rotate(90, expand=True), english.rotate(-90, expand=True)])
write('stamped.pdf', [english], stamp='Scanned with CamScanner')
write('numbers.pdf', [page(NUMBERS)])
write('faint.pdf', [noisy(page(ENGLISH, 190, 235)), noisy(strokes())], grey=True)
