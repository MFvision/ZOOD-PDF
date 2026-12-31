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

Arabic-Indic digits are not read reliably by any model here. 240 amounts and
dates in five faces, clean and as office copies, read whole and right: Arabic
model 0, Persian 53, Urdu 10 of 96; the digits cut out alone, with a character
whitelist, at other sizes or as a single line: 0 or 1. The Persian model is no
answer: of 72 it was 85 % sure of or more, 31 were wrong (6 read as 9, 4 and 5
mistaken).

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
