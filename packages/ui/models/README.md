# Scan & OCR models kept in the repository

## `ppocrv5-mobile-det.onnx` — the line finder

PaddleOCR's PP-OCRv5 mobile text detection model, Apache-2.0
(<https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det>), converted from
Paddle's own format to ONNX:

```
pip install paddlepaddle paddle2onnx          # Python 3.12
paddle2onnx --model_dir PP-OCRv5_mobile_det --model_filename inference.json \
  --params_filename inference.pdiparams --save_file det.onnx --opset_version 14
```

- `inference.pdiparams` sha256 `afa1820cb16c1fd0dad589d0f8b389139061c1ef6d68019685fd07be997dda5b`
- `ppocrv5-mobile-det.onnx` sha256 `6bdf743af375b13fbbeeb47a91a40063af5bfb7a7f197f6df8cb990dc827e5d6`

Served as `ocr/lines.onnx` (`vite/ocrModels.ts`) and run by onnxruntime-web
in its own worker (`src/ocr/detect.worker.ts`). Input: the page, RGB,
ImageNet-normalized, longest side 1600 in multiples of 32; output: a map of
the probability that each pixel is text, turned into line boxes by
`src/ocr/lines.ts`.

## Why (measured 2026-10-31)

Thirty pages with their true text: the corpus scans, two real scans from
`tests/corpus/arabic/realworld` (a 1977 typed decree from an office copier,
and a page of an old printed book, typed out by hand), and 24 pages made
from four office documents (a leave request, a lease, an IT circular, a
sales report) in eight Arabic faces, each as a clean 300 dpi scan, a 200 dpi
black-and-white office copy and a phone photo (the pages and how to make
them: `tests/corpus/arabic/ocr-bench/`). Share of the words read, by
`src/ocr/lines.measure.test.ts` (tesseract.js and onnxruntime-web in Node, the
same models the app ships):

| | Before: Tesseract finds the lines, Arabic + English together | Now: lines found, each evened out, Arabic first |
|---|---|---|
| Clean scans (8) | 88 % | 92 % |
| Office copies (8) | 80 % | 88 % |
| Phone photos (8) | 37 % | 87 % |
| Invoice, 200 dpi black and white | 60 % | 87 % |
| Shadowed and stained scan | 69 % | 89 % |
| Old printed book | 54 % | 64 % |
| 1977 typed decree | 34 % | 34 % (read whole: see below) |

In the app, through the interface (`apps/web/e2e/ocr.spec.ts`): the stained
scan 59 % → 85 % with no cleanup ticked, the invoice 67 % → 83 %.

A page read line by line with a mean confidence under 60 % is read whole too
and the better reading kept (a page turned 8° that the straightening could
not measure fell to 2 % line by line; read whole, 64 %).

English letters invented on Arabic pages (native Tesseract, the 30 pages):
25–196 a page before, none after, since English is read only where the
Arabic reading failed. In the app on the corpus's Arabic page with English
names in it, at most a misread word ("PDE" for PDF).

## Which language a line is in, faint print and direction (measured 2026-12-31)

The Arabic model reads clean Latin print as digits it is quite sure of
("certificate": "6111116316"), so low confidence alone left half an English
page unread in English (23 of 51 words). Every line that is not plainly Arabic
is now read in both and goes to the reading it bears out (`mergeEnglish`).
Words read right, before and after, on the same pages:

| | Before | Now |
|---|---|---|
| English pages, Arabic ticked too (4) | 89 of 204 | 204 of 204 |
| Arabic and English on one page | 26 of 29 | 29 of 29 |
| Clean scans (8, of 1098) | 1054 | 1070 (the second look below) |
| Office copies (8, of 1098) | 1036 | 1037 |
| Phone photos (8, of 1098) | 997 | 1030 (the second look below) |
| Invoice; crooked scan | 61 of 72; 168 of 179 | 64; 173 |
| Old book, 1977 decree | 142 of 223, 68 of 181 | 141, 66 |

A line read less than 75 % surely is read again with its contrast stretched,
and once more cut a fifth of its height wider, the surest reading kept: two
pages of faint grey print went from nothing to every word, eight phone photos
from 997 words to 1030. Every line cut wider from the start loses 23 words on
the office copies; every line stretched from the start loses words on clean
scans.

Direction: 45 pages read both ways up were 53 to 95 % sure upright and 20 to
43 % upside down; a page is turned only for a reading of 60 % or more that
beats the other by 20.

Arabic-Indic digits are not read by any Tesseract model here. 240 amounts and
dates in five faces, clean and as office copies, read whole and right: Arabic
model 0, Persian 53, Urdu 10 of 96; the digits cut out alone, with a character
whitelist, at other sizes or as a single line: 0 or 1. The Persian model is no
answer: of 72 it was 85 % sure of or more, 31 were wrong (6 read as 9, 4 and 5
mistaken). `arabic-digits.onnx` below reads them.

Tried and not taken:
- Tesseract's float `tessdata_best` Arabic model read clean scans better (91 %)
  but tesseract.js's WebAssembly cores cannot run float models (they abort on
  `DotProductSSE`).
- PaddleOCR's own Arabic recognizer (PP-OCRv5): good on photos, worse than
  Tesseract on print (39 % of the old book) and glues words together.
- Local vision models through llama.cpp (PaddleOCR-VL 1.6, Qari-OCR 0.3,
  Qwen3-VL 2B, Nuqta 0.8B): 1.5–5 minutes a page on four CPU cores, and no
  better on the hard pages (Qari: 42 % of the decree with invented English;
  PaddleOCR-VL: 43 % with invented words).

## `arabic-digits.onnx` — the reader of ٠١٢٣٤٥٦٧٨٩ (2026-12-31)

A small network of our own (392,000 weights, stored at half precision), served
as `ocr/digits.onnx` and run beside the line finder. It looks along a line 40
pixels high and says for every two pixels which digit or sign is there, a
space, or "a word or a Latin number, not for me". `src/ocr/digits.ts` turns
that into numbers and puts the sure ones in the place of what Tesseract made
of them.

- sha256 `0c8952d71cc6e58dd1e4870a7779226026221f298766d0c30c2ca8e469d69088`

Made by the scripts in `digits/`, run in a folder of their own (Python 3.12,
torch, onnx, onnxruntime, opencv-python-headless, pillow with raqm,
python-bidi, fonttools):

```
python3 fonts.py packs .                           # 44 Arabic families from Fontsource, OFL-1.1 (how to fetch them: fonts.py)
python3 lines.py SEED 5000 shards/sN.npz           # 40 times, another seed each time
python3 train.py 12000 first.pt
python3 train.py 12000 second.pt first.pt          # LR=3e-3, on 40 new shards
python3 measure.py second.pt 12
python3 export.py second.pt arabic-digits.onnx
```

The first round was made with an earlier, smaller network and lines without
bits of their neighbours in the cut; the scripts are as the second round had
them. The lines are drawn from the app's own words and made-up numbers, then
worn as a scanner, an office copier or a phone would. No document of anyone's
was used. Eight families are never trained on.

Measured 2026-12-31, whole numbers (amounts, dates, phone and identity
numbers) with every digit and sign right:

- Pages through the app's own steps in Node, 28 pages at 200 and 300 dpi, 16
  numbers each: 435 of 448, where Tesseract had 0. In the seven families
  never trained on, 343 of 352. In the app itself: `apps/web/e2e/ocr.spec.ts`.
- Single lines of the held-out families (`measure.py`, 30 of each kind): clean
  83 to 97 %, office copies 77 to 100 %, phone photos 73 to 100 %, best at 300
  dpi and worst at 100. Of the lines it was 90 % sure of or more, 2.4 % were
  wrong, and of those it was 60 % sure of or more, 4.4 %. A number is taken from
  60 % (`DIGIT_SURE`), since Tesseract's reading is wrong every time. On 360 lines
  without such a number it was never that sure of one.
- Dirt, which the lines it learned from had too little of: on 96 blank or good
  pages with drawn specks it read numbers of ٠, ١, ٥, ٦ and ٩, up to 99 % sure,
  so a number of those digits alone is taken from 97 % (`DIRT_SURE`). 86 of 90
  short printed ones (١٥٠, ٥٠, ١٠٠) are that sure; dirt was 4 times. A blank
  page whose dirt is all that was read has no text (`saysAnything`, lines.ts).
- One digit alone in a cell: 88 of 100 (ten digits in five faces), from 98 %. A
  ٠, ١, ٥, ٦ or ٩ by itself is taken only where other numbers stand above or
  under it (`settleAlone`). A lone ٠ is so small that the line finder does not
  see it. What was seen and not taken is counted, and the page is named.
- Over «لا», «إلا», «هو» and «AV» in print it said no number, so where it is
  sure, ٧ and ٨٧ take the place of a «لا» or an «AV» Tesseract made of them.

Known limits: it does not read handwriting; a short number of ٠, ١, ٥, ٦ and ٩
is left out when the print is unclear, and on a very dirty page a speck can
still, seldom, be one; a faint ٠ at the end of a number
can be lost (1 of 448 above); a ٬ and a ٫ that look the same are told apart by
the digits around them, and where those leave it open (١٢٬٧٥٠ or ١٢٫٧٥٠) and
the network is unsure, the old reading stays.

Lengths and weights (`arabicUnits.ts`): the network says "a letter" for the unit
beside a number, or takes the «م» for a digit («٣٨م» was ٥٣٨). Every Arabic unit
hangs under the line the digits stand on, so the two are parted by that, and each
is read alone. Two things learnt (2027-01-02):

- It is surest of a number shown alone with white of 0.15 of its height around
  it. With the whole line's white «٩٣» was half as sure, and what it was not sure
  of was thrown away.
- Where as many signs as it names do not stand there, its answer is not taken
  («٥٠» was ٥ at 99.7 %). A «٬» is told from a ٢ and a «٫» by how high it stands.

On 15 pages in Naskh, Cairo and Noto Sans, each at three places, 466 of 504
values are right (150 before). Not read, and named: a ٧ that touches its «كغ» in
Noto Sans, «٢كم» in a sentence in Cairo, «٣غ».
