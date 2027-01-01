"""python3 move.py signs.pdf out.pdf: page 11 moved twelve ways by 0 to 2 pixels"""
import re, sys, zlib
from PIL import Image
import io
from pypdf import PdfReader
ims = [p.images[0].image.convert('L') for p in PdfReader(sys.argv[1]).pages]
which = [int(n) for n in sys.argv[3:]] or [10]
M = [(0,0),(1,0),(0,1),(1,1),(2,1),(1,2),(2,2),(.5,.5),(.3,.7),(1.5,.5),(.7,1.3),(1.6,1.6)]
out = [b'<</Type/Catalog/Pages 2 0 R>>', b'']
kids = []
for im, dx, dy in [(ims[n], dx, dy) for n in which for dx, dy in (M if len(which) == 1 else M[1:7:2] + M[9:10])]:
    p = im.transform(im.size, Image.AFFINE, (1, 0, -dx, 0, 1, -dy), Image.BICUBIC, fillcolor=255)
    W, H = im.size; z = zlib.compress(p.tobytes()); k = len(out) + 1
    c = b'q 595.2 0 0 841.9 0 0 cm /I Do Q'
    out += [b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 595.2 841.9]/Resources<</XObject<</I %d 0 R>>>>/Contents %d 0 R>>' % (k + 1, k + 2),
            b'<</Type/XObject/Subtype/Image/Width %d/Height %d/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode/Length %d>>\nstream\n' % (W, H, len(z)) + z + b'\nendstream', b'<</Length %d>>\nstream\n' % len(c) + c + b'\nendstream']
    kids.append(b'%d 0 R' % k)
out[1] = b'<</Type/Pages/Count %d/Kids[%s]>>' % (len(kids), b' '.join(kids))
f = b'%PDF-1.7\n'; at = []
for i, o in enumerate(out): at.append(len(f)); f += b'%d 0 obj\n' % (i + 1) + o + b'\nendobj\n'
x = len(f); f += b'xref\n0 %d\n0000000000 65535 f \n' % (len(out) + 1) + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer\n<</Root 1 0 R/Size %d>>\nstartxref\n%d\n%%%%EOF' % (len(out) + 1, x)
open(sys.argv[2], 'wb').write(f); print(len(ims), len(kids), len(f))
