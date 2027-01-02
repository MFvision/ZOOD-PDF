"""The small scans `apps/web/e2e/ocr.spec.ts` reads, with invented text:

    python3 make.py        (Pillow with raqm, numpy)

english.pdf   one page of English print and one line of Arabic with an English name
turned.pdf    the same Arabic page upside down, the English one on its left side and on its right
stamped.pdf   an English scan with "Scanned with CamScanner" as real text under it
footer.pdf    an English scan with three lines of small print, some 360 letters, as real text along its foot
numbers.pdf   Arabic with Arabic-Indic numbers, and Latin ones, at 200 dpi
faint.pdf     English print of grey 190 on grey 235, then a page of pencil strokes and no words
dirty.pdf     the Arabic table of columns.pdf with specks of dirt on it, then four blank sheets with dirt
signs.pdf     two-column lists: amounts with points and strokes (Cairo), yes and no, codes in Latin letters; ranges and amounts inside lines of Arabic; then lists again: Arabic sevens, yes and no in Cairo, whole numbers
lengths.pdf   two-column lists of lengths, areas and weights with their units, then lengths inside lines of Arabic, then two lists more: in frames, and in other units
percents.pdf  two-column lists: amounts under zero, percents, amounts that begin with a point, all of them in brackets; then percents inside lines of Arabic and of English, and a list with dashes alone
arabic-units.pdf  two-column lists in Arabic digits: lengths and weights in two faces (and in frames), then inside lines of Arabic; amounts and counts alone; and counts with a word, which are no lengths
columns.pdf   a table without lines, a name, a phone number, an amount and a date a row: names in Arabic, then in English
"""
import io, os, random, zlib
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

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


ROWS = [('31,939.38', '0512345670', '24/07/2026', 'ريم', 'Reem'), ('23,631.13', '0512345127', '07/01/2026', 'خالد', 'Khalid'), ('49,810.11', '0512341606', '11/11/2026', 'نورة', 'Noura'),
        ('22,144.29', '0512395138', '09/01/2026', 'محمد', 'Mohammed'), ('45,937.18', '0512624943', '03/07/2026', 'عبدالله', 'Abdullah'), ('41,612.37', '0512515124', '28/12/2026', 'سعد', 'Saad'),
        ('30,088.66', '0512203197', '12/05/2026', 'ريم', 'Reem'), ('69,009.68', '0512697283', '16/12/2026', 'خالد', 'Khalid'), ('40,353.00', '0512918374', '19/12/2026', 'نورة', 'Noura'), ('63,074.35', '0512199184', '27/09/2026', 'محمد', 'Mohammed')]


def columns(name):
    im = Image.new('L', (W, H), 255)
    d = ImageDraw.Draw(im)
    latin, arabic = ImageFont.truetype(FONTS + 'Inter-Regular-static.ttf', 34), ImageFont.truetype(FONTS + 'NotoNaskhArabic-Regular-static.ttf', 38)
    for k, row in enumerate(ROWS):
        y = 260 + 110 * k
        for x, text in zip((190, 560, 930), row):
            d.text((x, y), text, font=latin, fill=0)
        if name == 3:
            d.text((W - 190, y), row[3], font=arabic, fill=0, direction='rtl', anchor='ra')
        else:
            d.text((1280, y), row[4], font=latin, fill=0)
    return im


# A list of short names and small quantities, each line of it no wider than a word or two.
ITEMS = ['قلم أزرق', 'دفتر كبير', 'مسطرة خشب', 'ورق أبيض', 'حبر أسود', 'ممحاة', 'مقص حديد', 'غراء', 'مجلد أخضر', 'ظرف بريد', 'لاصق شفاف', 'دبابيس']


def listed(quantities, latin, face=None, direction=None, ruled=False, close=False):
    im = Image.new('L', (W, H), 255)
    d = ImageDraw.Draw(im)
    arabic = ImageFont.truetype(FONTS + 'NotoNaskhArabic-Regular-static.ttf', 42)
    for k, (item, quantity) in enumerate(zip(ITEMS, quantities)):
        d.text((W - 190, 260 + 120 * k), item, font=arabic, fill=0, direction='rtl', anchor='ra')
        face_here = face or (ImageFont.truetype(FONTS + 'Inter-Regular-static.ttf', 37) if latin else arabic)
        d.text((400, 260 + 120 * k), quantity, font=face_here, fill=0, direction=direction)
        if ruled:  # the cell's lines, close to the number
            x0, y0, _, y1 = d.textbbox((400, 260 + 120 * k), quantity, font=face_here)
            d.rectangle((x0 - 14, y0 - 22, x0 + 330, y1 + 22), outline=0, width=2)
        if close:  # all four of them
            x0, y0, x1, y1 = d.textbbox((400, 260 + 120 * k), quantity, font=face_here)
            d.rectangle((x0 - 9, y0 - 12, x1 + 9, y1 + 12), outline=0, width=2)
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
        for k, line in enumerate((stamp or '').splitlines()):
            draw += f' BT /F1 {9 if stamp == line else 7} Tf 20 {14 + 9 * k} Td ({line}) Tj ET'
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


def dirty(seed):
    dice = random.Random(seed)
    im = Image.new('L', (W, H), 255)
    d = ImageDraw.Draw(im)
    for _ in range(dice.choice([20, 60, 150, 400, 900])):
        x, y, r = dice.randrange(W), dice.randrange(H), dice.choice([1, 1, 2, 2, 3, 4, 6])
        d.ellipse((x - r, y - r, x + r * dice.choice([1, 1, 2, 4, 8]), y + r), fill=0)
    x, y = 300, dice.randrange(200, 2000)
    for _ in range(dice.choice([4, 8, 15])):
        x += dice.randrange(18, 40)
        d.ellipse((x, y + dice.randrange(-8, 8), x + dice.randrange(3, 16), y + dice.randrange(8, 22)), fill=0)
    return im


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
write('columns.pdf', [columns(3), columns(4)])
write('dirty.pdf', [ImageChops.darker(columns(3), dirty(3)), dirty(2), dirty(7), dirty(23), dirty(6)])
write('footer.pdf', [english], stamp='\n'.join(['Green Valley Garden Tools Limited, registered in the eastern district under number 4400123, capital fully paid, and all of its branches open daily',
      'Goods stay ours until they are paid for in full; claims for damage are taken within seven days of the date of delivery stated on this page',
      'Head office: 12 Orchard Road, second floor, next to the public library. Letters to the office are answered in the order they come in, mostly by post']))
smudged = page(ARABIC)
for y, amount, blur in ((1180, '١٥٠', 4.5), (1300, '٥٩٠', 5.5)):
    patch = Image.new('L', (300, 90), 255)
    ImageDraw.Draw(patch).text((40, 5), amount, font=ImageFont.truetype(FONTS + 'NotoNaskhArabic-Regular-static.ttf', 42), fill=0)
    smudged.paste(patch.filter(ImageFilter.GaussianBlur(blur)), (400, y))
write('list.pdf', [listed(['٣', '٢', '١', '٤', '٥', '٧', '٨٧', '٦', '٩٩', '١٥٠', '٩', '٧٥'], False), listed(['3', '7.5', '1', '1/2', '75', '7', '1,200', '20', '100', '8', '400', '12'], True), smudged], grey=True)
cairo = ImageFont.truetype(os.path.join(HERE, '../../fonts/Cairo-Variable.ttf'), 40)
write('signs.pdf', [listed(['7.5', '1/2', '3.14', '21.5', '5-7', '10.25', '1,500', '0.5', '99.9', '12.75', '1/4', '2.5'], True, cairo),
                    listed(['نعم', 'لا', 'لا', 'نعم', 'لا', 'نعم', 'نعم', 'لا', 'لا', 'نعم', 'لا', 'لا'], False),
                    listed(['V', 'A4', 'IV', 'B12', 'XL', 'V', 'C3', 'VI', 'AB', 'A5', 'IV', 'M6'], True),
                    page(['الموعد 10:30 صباحا', 'المدة من 5-7 أيام', 'النسبة 7.5 بالمئة', 'الكمية 1,500 حبة', 'نصف 1/2 كوب', 'الوزن 911 غرام']),
                    listed(['٧', '١٧', '٧٥', '٧', '٨٧', '٧', '١٧', '٧٧', '٥٧', '٧', '٧١', '١٧'], False),
                    listed(['نعم', 'لا', 'نعم', 'نعم', 'لا', 'نعم', 'نعم', 'لا', 'نعم', 'نعم', 'لا', 'نعم'], False, cairo),
                    listed(['172', '57', '9959', '911', '105', '34', '12', '1100', '7', '250', '99.9', '1.5'], True),
                    listed(['6م', '12م', '3م', '9م', '15م', '10م', '6م', '15م', '9م', '12م', '3م', '10م'], False, cairo, 'rtl'),
                    listed(['4م', '6م', '40م', '3م', '7كغ', '9م', '15م', '6م', '12م', '9م', '4م', '10م'], False, cairo, 'rtl'),
                    # Two pixels to the right and down: there 11,111 was saved as letters, and no page was named.
                    ImageChops.offset(listed(['11/11/2026', '1/11/2026', '11/1/2026', '1/1/2026', '12/11/2026', '11/12/2026', '10/11/2026', '1/12/2026', '1,100', '11.1', '110', '11,111'], True), 2, 2),
                    # Inside the lines of a table 11,100.00 was saved as 11,700.00, and brackets were turned round or lost.
                    ImageChops.offset(listed(['110', '(1,100)', '11,100.00', '(11)', '1110', '(45)', '1100', '(110)', '211.10', '(7.50)', '71', '(1,711)'], True, ruled=True), 2, 2)], grey=True)
# «120م» was saved as «0م» and «120م²» as «0م», and not every such page was named (2027-01-01).
write('lengths.pdf', [listed(['120م', '85م', '200م', '4م', '310م', '95م', '140م', '7م', '1100م', '60م', '45م', '250م'], False),
                      listed(['120م²', '85م²', '200م²', '4م²', '310م²', '95م²', '140م²', '7م²', '1100م²', '60م²', '45م²', '250م²'], False, cairo),
                      listed(['12كم', '4كم', '350كم', '18كم', '7كم', '90كم', '11كم', '40كم', '5كم', '3كم', '111كم', '6كم'], False),
                      listed(['2.5م', '3م', '1.75م', '4م', '0.5م', '12م', '3.25م', '6م', '10م', '8.5م', '2م', '1.2م'], False, cairo),
                      listed(['50kg', '25kg', '5kg', '4kg', '10kg', '100kg', '75kg', '1kg', '30kg', '7kg', '11kg', '20kg'], True),
                      page(['المساحة 120م شرقا', 'مساحة الأرض 450م وعرضها 15م', 'الطول 25م والعرض 18م', 'المسافة 12كم من المدينة', 'الوزن 50كغ لكل كيس', 'على عمق 2.5م تقريبا']),
                      # In a frame of its own «120كم» was «0كم», and «12طن» was «2طن».
                      listed(['15كم', '120كم', '8كم', '3.5كم', '250كغ', '12كغ', '1.5كغ', '75كغ', '40كم', '9كغ', '110كم', '500كغ'], False, close=True),
                      listed(['30سم', '120سم', '5طن', '20لتر', '12طن', '45سم', '200لتر', '3طن', '60سم', '8لتر', '75سم', '40طن'], False, cairo)])
# «15%» was saved as 1596 in a table and as 9015 in a sentence, -7 as 7 and .5 as 5 (2027-01-01).
write('percents.pdf', [listed(['-7', '-1,250.00', '350', '-45.5', '1,100.00', '-110', '-3', '62', '-999', '-0.5', '15', '-12'], True),
                       listed(['15%', '7%', '100%', '2.5%', '50%', '20%', '4%', '75%', '12.5%', '5%', '33%', '0.5%'], True),
                       listed(['.5', '.75', '1.5', '.25', '7', '.1', '.05', '12', '.9', '3.25', '.33', '.6'], True),
                       listed(['(15%)', '(-7)', '40', '(2.5%)', '12', '(-350)', '(8%)', '95', '(60%)', '(-45)', '7', '(100%)'], True),
                       page(['ضريبة القيمة المضافة 15% من المبلغ', 'نسبة الإنجاز 75% هذا الشهر', 'خصم 2.5% على الطلب', 'بنسبة 100% من العقد', 'الدفعة الأولى 30% والثانية 70%', 'حصة الشريك 49% فقط']),
                       page(['VAT is 15% of the total', 'About 75% is done this month', 'A discount of 2.5% on each order', 'It covers 100% of the work', 'First 30% and then 70% later', 'The share is 49% only']),
                       # A dash alone, for none, was left out.
                       listed(['-', '12', '7', '-', '350', '40', '-', '95', '1,200', '15', '-', '62'], True)])
# «١٤٥م» was lost or became another number: «٣٨م» was saved as ٥٣٨. Amounts were thrown away for a doubt, and «٥٠» was ٥ (2027-01-01).
noto = ImageFont.truetype(FONTS + 'NotoSansArabic-Regular-static.ttf', 40)
write('arabic-units.pdf', [listed(['١٤٥م', '٣٨م', '٦٠كم', '٩٣كم', '٢٧٫٣م', '٥كم', '٨٥كغ', '٤٩م', '٢٤٨م', '٤٧٬٣٨٥كغ', '٧م', '٣٧كغ'], False),
                           listed(['٨٩م', '٣٣١كم', '٢٩٨كغ', '٧٢٦م', '٦٠كغ', '٣٥١م', '٨كغ', '١٢٠م', '٣كم', '٥٦٫٥م', '٢٦٩كم', '٧٧٫٥كغ'], False, cairo, close=True),
                           page(['طول الجدار ١٤٥م وهو طويل', 'وزن الحمولة ١٦٤كغ فقط', 'تبعد المزرعة ٣٨٧كم عن المدينة', 'سمك اللوح ٢٨٢سم على الأقل', 'الطول الكلي للسور ٣٨٠م', 'وصلت الكمية ٤٥كغ من الحديد']),
                           listed(['٨٦٬٩٥٨', '٧١٥', '٥٠', '٧٣٬٦٤٦', '٩٣٧', '٢٠٥', '٥٤٬٧٨٧', '٨١٦', '٣٧٬٩٠٣', '٩٧٬٧٨٧', '٢٥٥', '٤٨٬٩٠٦'], False, noto),
                           listed(['٧١٨ كرسي', '٣ اسم', '٥ أقلام', '٦٤ طالب', '٢٩ مكتب', '٨ علم', '٤٥ كتاب', '٣٦ قلم', '٧٢ غلاف', '٩٤ رقم', '٥٣ ممر', '٢٨ لوحة'], False)])
