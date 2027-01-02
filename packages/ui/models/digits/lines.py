"""Lines of Arabic text with numbers in them, drawn and worn as a scanner, an
office copier or a phone would, with what stands on each from left to right.

    python3 lines.py SEED COUNT OUT.npz        (run in the folder fonts.py wrote)

Eight typefaces (HELD) are never trained on: measure.py draws its lines with them.
The words are the app's own interface texts.
"""

import os, random, json, re, sys, numpy as np, cv2
from PIL import Image, ImageDraw, ImageFont, ImageOps
from bidi.algorithm import get_display

UI = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../src/i18n/')
F = json.load(open('fonts.json'))
HELD = {'noto-naskh-arabic', 'cairo', 'cairo-play', 'tajawal', 'ibm-plex-sans-arabic', 'lateef', 'almarai', 'amiri'}


def words(f, rx):
    return sorted({w for v in json.load(open(UI + f)).values() for w in re.findall(rx, v) if 1 <= len(w) <= 14})


AW = words('ar.json', r'[\u0621-\u0652،؛؟]+')
EW = words('en.json', r"[A-Za-z][A-Za-z'’.,-]*")
AD = '٠١٢٣٤٥٦٧٨٩'
# classes: 0 blank, digits, Persian 4 5 6, separators, space, x
CH = list(AD) + list('۴۵۶') + list('.,/-:%()+') + ['٫', '٬', '،'] + [' ', 'x']
ID = {c: i + 1 for i, c in enumerate(CH)}
ID['٪'] = ID['%']
for a, b in zip('۰۱۲۳۷۸۹', '٠١٢٣٧٨٩'):
    ID[a] = ID[b]
H = 40
EDGE = 12  # white put at both ends, as digits.ts does


def number(r):
    d = lambda n: ''.join(r.choice('0123456789') for _ in range(n))
    k = r.random()
    nz = lambda n: r.choice('123456789') + d(n - 1) if n > 1 else r.choice('123456789')

    def group(s, sep):
        o = ''
        for i, c in enumerate(s):
            o += (sep if i and (len(s) - i) % 3 == 0 else '') + c
        return o

    if k < 0.34:
        s = nz(r.randint(1, 7))
        sep = r.choice(['٬', '٬', ',', '،', ''])
        s = group(s, sep)
        if r.random() < 0.35:
            s += r.choice(['٫', '٫', '.', ','] if sep != ',' else ['.', '٫']) + d(r.choice([1, 2, 2, 2, 3]))
        if r.random() < 0.08:
            s += '%'
        elif r.random() < 0.05:
            s = r.choice(['-', '+']) + s
        return s
    if k < 0.56:
        dd = f'{r.randint(1,31)}'
        mm = f'{r.randint(1,12)}'
        y = str(r.choice([r.randint(1380, 1450), r.randint(1950, 2040)]))
        if r.random() < 0.6:
            dd = dd.zfill(2)
            mm = mm.zfill(2)
        if r.random() < 0.1:
            y = y[2:]
        p = [dd, mm, y]
        if r.random() < 0.25:
            p = p[::-1]
        return r.choice(['/', '/', '/', '-', '.', '.']).join(p)
    if k < 0.68:
        return r.choice(['05' + d(8), '01' + d(8), '9665' + d(8), '+9665' + d(8), '920' + d(6), '05' + d(1) + '-' + d(7)])
    if k < 0.8:
        return r.choice(['1', '2', '7']) + d(9)
    if k < 0.9:
        return nz(r.randint(1, 4))
    if k < 0.93:
        return f'{r.randint(0,23)}:{r.randint(0,59):02}'
    if k < 0.96:
        return nz(r.randint(1, 2)) + '-' + nz(r.randint(1, 3))
    if k < 0.98:
        return '(' + nz(r.randint(1, 3)) + ')'
    return d(r.randint(8, 18))


C = {}


def font(p, s):
    k = (p, s)
    if k not in C:
        if len(C) > 600:
            C.clear()
        C[k] = ImageFont.truetype(p, s, layout_engine=ImageFont.Layout.RAQM)
    return C[k]


def cmapof(p, cache={}):
    if p not in cache:
        from fontTools.ttLib import TTFont

        cache[p] = set(TTFont(p, lazy=True).getBestCmap())
    return cache[p]


def arabicnum(s, persian):
    base = 0x6F0 if persian else 0x660
    return ''.join(chr(base + int(c)) if c.isdigit() else c for c in s)


def line(r, fonts, n=None, only=None):
    """one drawn line, white=paper; returns gray image (natural scale), label ids, logical strings of the numbers"""
    p = r.choice(fonts)
    f = F[p]
    s = r.randint(30, 78)
    A = font(p, s)
    Lp = f.get('lat')
    Lf = font(Lp, s) if Lp else A
    persian = f['per'] and r.random() < 0.08
    items = []
    if only is not None:
        items = only
    else:
        for _ in range(n or r.choice([1, 1, 2, 3, 3, 4, 5, 6])):
            q = r.random()
            if q < 0.5:
                items.append(('n', number(r)))
            elif q < 0.82:
                items.append(('a', r.choice(AW)))
            elif q < 0.9:
                items.append(('e', r.choice(EW)))
            else:
                items.append(('l', number(r)))
    parts = []
    nums = []
    ac = cmapof(p)
    lc = cmapof(Lp) if Lp else set()
    for k, t in items:
        if k == 'n':
            t = arabicnum(t, persian)
            if r.random() < 0.06 and only is None:
                t += r.choice(['.', '،', ':'])
            if r.random() < 0.5:
                t = t.replace('%', '٪')
            t = ''.join(c if ord(c) in ac or ord(c) in lc else {'٫': ',', '٬': ',', '٪': '%', '،': ','}.get(c, '') for c in t)
            v = get_display(t, base_dir='R')
            g = []
            x = 0
            tr = r.random() < 0.12 and r.uniform(0, 0.12) * s or 0
            for c in v:
                ft = A if ord(c) in ac else Lf
                g.append((c, ft, x))
                x += ft.getlength(c) + tr
            parts.append(('n', g, x, [ID[c] for c in v]))
            nums.append(t)
        elif k == 'a':
            t = ''.join(c for c in t if ord(c) in ac) or 'و'
            parts.append(('a', t, A.getlength(t, direction='rtl'), [ID['x']]))
        else:
            t = ''.join(c for c in t if ord(c) in lc) if Lp else ''
            if not t:
                continue
            parts.append(('l', t, Lf.getlength(t), [ID['x']]))
    if not parts:
        return None
    gap = [max(0.18, r.gauss(0.3, 0.08)) * s * (1 if r.random() < 0.93 else r.uniform(1.5, 5)) for _ in parts]
    W = int(sum(q[2] for q in parts) + sum(gap) + s * 2.4)
    Hh = int(s * 2.6)
    im = Image.new('L', (W, Hh), 255)
    d = ImageDraw.Draw(im)
    base = int(s * 1.6)
    x = s * 1.2
    lab = []
    vis = parts[::-1]
    ys = []
    rule = r.random() < 0.12
    for i, q in enumerate(vis):
        if i:
            if rule and gap[i] > 0.28 * s and r.random() < 0.5:
                xx = x + gap[i] * 0.5
                d.line([(xx, 0), (xx, Hh)], fill=0, width=r.randint(1, 4))
            x += gap[i]
            lab.append(ID[' '])
        if q[0] == 'n':
            for c, ft, gx in q[1]:
                d.text((x + gx, base), c, font=ft, fill=0, anchor='ls')
        elif q[0] == 'a':
            d.text((x, base), q[1], font=A, fill=0, anchor='ls', direction='rtl')
        else:
            d.text((x, base), q[1], font=Lf, fill=0, anchor='ls')
        lab += q[3]
        x += q[2]
    a = np.asarray(im)
    if rule and r.random() < 0.4:
        a = a.copy()
        y = int(base + s * r.uniform(0.45, 0.6))
        a[y : y + r.randint(1, 4)] = 0
    return a, lab, nums, s, base


def crowd(r, a, s, base, fonts):
    """pieces of the lines above and below, as a slanted line's box takes in"""
    p = r.choice(fonts)
    A = font(p, s)
    im = Image.fromarray(a)
    im = ImageOps.expand(im, (0, s * 2, 0, s * 2), 255)
    d = ImageDraw.Draw(im)
    ac = cmapof(p)
    for up in (-1, 1):
        x = r.uniform(-1, 3) * s
        while x < im.size[0]:
            t = ''.join(c for c in r.choice(AW) if ord(c) in ac) or 'و'
            t = t if r.random() < 0.8 else arabicnum(number(r), False)
            t = ''.join(c for c in t if ord(c) in ac)
            d.text((x, base + 2 * s + up * r.uniform(1.7, 2.5) * s), t, font=A, fill=0, anchor='ls')
            x += A.getlength(t) + r.uniform(0.3, 4) * s
    return np.asarray(im)


def flatten(a):
    h, w = a.shape
    col = a.max(0).astype(np.uint8)[None]
    k = 2 * max(4, h) + 1
    paper = cv2.dilate(col, np.ones((1, k), np.uint8), borderType=cv2.BORDER_CONSTANT, borderValue=0)[0].astype(np.float32)
    return np.minimum(255, np.rint(a * 255.0 / np.maximum(paper, 1))).astype(np.uint8)


def strengthen(a):
    hist = np.cumsum(np.bincount(a.ravel(), minlength=256))
    n = a.size
    ink = int(np.searchsorted(hist, 0.03 * n))
    paper = int(np.searchsorted(hist, 0.6 * n))
    if paper - ink < 24:
        return a
    return np.clip(np.rint((a.astype(np.float32) - ink) * 255 / (paper - ink)), 0, 255).astype(np.uint8)


def degrade(r, rng, a, kind=None, dpi=None, ink=None, slant=1.1):
    """kind clean / copy / photo"""
    kind = kind or r.choice(['clean', 'clean', 'copy', 'photo'])
    h, w = a.shape
    dpi = dpi or r.choice([100, 120, 150, 150, 200, 200, 300, 300, 300])
    ink = ink if ink is not None else (r.randint(0, 80) if r.random() < 0.8 else r.randint(80, 185))
    pap = r.randint(225, 255) if ink < 150 else 235
    f = pap - (255 - a.astype(np.float32)) * (pap - ink) / 255
    if r.random() < 0.5 or kind == 'photo':
        t = r.uniform(-slant, slant)
        M = cv2.getRotationMatrix2D((w / 2, h / 2), t, 1)
        f = cv2.warpAffine(f, M, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=float(pap))
    q = dpi / 300.0
    sw, sh = max(8, round(w * q)), max(8, round(h * q))
    if q < 1:
        f = cv2.resize(f, (sw, sh), interpolation=cv2.INTER_AREA)
    b = r.uniform(0, 0.5) if kind != 'photo' else r.uniform(0.4, 1.3)
    if b > 0.25:
        f = cv2.GaussianBlur(f, (0, 0), b)
    if kind == 'photo':
        lx = np.linspace(r.uniform(0.5, 1), r.uniform(0.5, 1), f.shape[1], dtype=np.float32)
        f = f * lx[None]
    sd = r.uniform(0, 9) if kind != 'photo' else r.uniform(2, 9)
    f = f + rng.normal(0, sd, f.shape).astype(np.float32)
    if kind == 'copy' and ink < 130:
        f = np.where(f > (pap * 0.5 + ink * 0.5) + r.uniform(-25, 30), 255, 0).astype(np.float32)
        sp = rng.random(f.shape) < r.choice([0, 0, 0.0005, 0.001])
        f[sp] = 0
    u = np.clip(f, 0, 255).astype(np.uint8)
    if kind == 'photo' or r.random() < 0.35:
        u = cv2.imdecode(cv2.imencode('.jpg', u, [cv2.IMWRITE_JPEG_QUALITY, r.randint(35, 90)])[1], 0)
    if q < 1:
        u = cv2.resize(u, (w, h), interpolation=r.choice([cv2.INTER_NEAREST, cv2.INTER_LINEAR, cv2.INTER_CUBIC]) if kind != 'photo' else cv2.INTER_CUBIC)
    return u


def cut(r, a, clean, s, strong=None, roomy=False):
    """as the line finder cuts: ink box and some more"""
    ys = np.where((clean < 128).sum(1) > 0)[0]
    if len(ys) == 0:
        return None
    y0, y1 = ys[0], ys[-1] + 1
    h = y1 - y0
    if h > 2.2 * s:
        y0, y1 = int(0.35 * s), int(2.1 * s)
        h = y1 - y0
    if h < 0.85 * s:
        e = (0.85 * s - h) * r.uniform(0.3, 1)
        k = r.random()
        y0 -= e * k
        y1 += e * (1 - k)
    y0 = int(max(0, y0 + h * r.uniform(-0.3, 0.03)))
    y1 = int(min(a.shape[0], y1 + h * r.uniform(-0.03, 0.3)))
    xs = np.where((clean < 128).sum(0) > 0)[0]
    x0 = int(max(0, xs[0] - r.uniform(0.02, 0.9) * s))
    x1 = int(min(a.shape[1], xs[-1] + r.uniform(0.02, 0.9) * s))
    if roomy:
        y0 = int(max(0, y0 - h * r.uniform(0, 0.7)))
        y1 = int(min(a.shape[0], y1 + h * r.uniform(0, 0.7)))
    c = flatten(a[y0:y1, x0:x1])
    if strong if strong is not None else r.random() < 0.45:
        c = strengthen(c)
    w = max(16, round(c.shape[1] * H / c.shape[0]))
    c = cv2.resize(c, (w, H), interpolation=cv2.INTER_LINEAR)
    return cv2.copyMakeBorder(c, 0, 0, EDGE, EDGE, cv2.BORDER_CONSTANT, value=255)


def sample(r, rng, fonts, maxw=900):
    while True:
        o = line(r, fonts)
        if o is None:
            continue
        a, lab, nums, s, b = o
        if r.random() < 0.3:
            full = crowd(r, a, s, b, fonts)
            clean = np.pad(a, ((s * 2, s * 2), (0, 0)), constant_values=255)
            c = cut(r, degrade(r, rng, full, slant=3), clean, s, roomy=True)
        else:
            c = cut(r, degrade(r, rng, a), a, s)
        if c is None or c.shape[1] > maxw or len(lab) * 2 > c.shape[1] // 2:
            continue
        return c, lab


TRAIN = [p for p, v in F.items() if v['fam'] not in HELD]
TEST = [p for p, v in F.items() if v['fam'] in HELD]
if __name__ == '__main__':
    seed, n, out = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
    r = random.Random(seed)
    rng = np.random.default_rng(seed)
    I = []
    Ls = []
    for i in range(n):
        c, l = sample(r, rng, TRAIN)
        I.append(c)
        Ls.append(l)
    W = np.array([c.shape[1] for c in I])
    np.savez(out, w=W, img=np.concatenate([c.T.reshape(-1) for c in I]), n=np.array([len(l) for l in Ls]), lab=np.array(sum(Ls, []), dtype=np.uint8))
