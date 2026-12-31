# Finding the blanks on a scanned form: how well, measured

Prepare form's Detect fields looks into the picture of a page that was scanned or
photographed (`forms.detect`, `packages/core/API.md`). This file holds how much of what is
there it finds, on forms drawn for the purpose, and how to measure again.

**Nothing here is a real person's form.** Every page is made up by
`tests/fixtures/forms-scanned/make.py`, which also writes down where its blanks truly are.

## What is measured

A blank counts as found only when a proposal of its kind lies over it: most of its length and
of its height, and on the line when it is a line. Every other proposal is wrong. A name is
right when it says what the blank's own label says, once the words on the page are known; the
kind is right when a date is a date, a signature a signature, and so on.

```bash
cargo run --release --manifest-path packages/core/Cargo.toml -p warraq-core \
  --example detect_fields -- --scans
```

- **The first set** (24 pages, and one typed page with a scanned part): eight pages in English,
  Arabic and both, each clean and worn two ways: `a` turned by 0.7 degrees, noisy, speckled and
  a little blurred; `b` turned by -1.8 degrees, faint, with a shadowed edge and broken lines.
  Both are JPEG at quality 35. The detector was written against these.
- **The second set** (30 pages): ten pages drawn after the detector was written, with other
  sizes, line weights, layouts and fonts, and each worn two of three other ways: `c` a copier's
  pure black and white, turned by 1.1 degrees; `d` a phone's photo of the sheet on a dark
  table, seen at an angle and lit from one side; `e` a small scan at 110 dots an inch, turned by
  -2.6 degrees.

## The first run of each set, before anything was made better on it

First set (2026-12-31, the detector as first written; the two-language form's names counted in
one language only then):

| Page | Blanks | Found | Wrong | Named |
|---|---|---|---|---|
| `en-lines.pdf` | 14 | 14 | 1 | 12/12 |
| `en-lines-a.pdf` | 14 | 14 | 0 | 12/12 |
| `en-lines-b.pdf` | 14 | 12 | 4 | 9/10 |
| `ar-lines.pdf` | 14 | 14 | 0 | 11/12 |
| `ar-lines-a.pdf` | 14 | 14 | 0 | 11/12 |
| `ar-lines-b.pdf` | 14 | 11 | 0 | 11/11 |
| `en-boxes.pdf` | 19 | 19 | 0 | 19/19 |
| `en-boxes-a.pdf` | 19 | 19 | 0 | 19/19 |
| `en-boxes-b.pdf` | 19 | 16 | 0 | 16/16 |
| `ar-table.pdf` | 34 | 34 | 0 | 27/34 |
| `ar-table-a.pdf` | 34 | 34 | 0 | 27/34 |
| `ar-table-b.pdf` | 34 | 29 | 0 | 21/29 |
| `ar-dots.pdf` | 12 | 8 | 0 | 5/8 |
| `ar-dots-a.pdf` | 12 | 10 | 0 | 7/10 |
| `ar-dots-b.pdf` | 12 | 9 | 0 | 6/9 |
| `en-comb.pdf` | 12 | 12 | 2 | 6/12 |
| `en-comb-a.pdf` | 12 | 12 | 0 | 5/12 |
| `en-comb-b.pdf` | 12 | 7 | 13 | 4/7 |
| `bi-form.pdf` | 13 | 13 | 2 | 3/13 |
| `bi-form-a.pdf` | 13 | 13 | 2 | 3/13 |
| `bi-form-b.pdf` | 13 | 13 | 2 | 3/13 |
| `printed.pdf` | 0 | 0 | 0 | 0/0 |
| `printed-a.pdf` | 0 | 0 | 0 | 0/0 |
| `printed-b.pdf` | 0 | 0 | 0 | 0/0 |
| `mixed.pdf` | 8 | 8 | 1 | 8/8 |

Second set (2026-12-31, the detector as committed in `ced886a7`):

| Page | Blanks | Found | Wrong | Named |
|---|---|---|---|---|
| `cells.pdf` | 39 | 23 | 0 | 21/23 |
| `cells-c.pdf` | 39 | 23 | 0 | 21/23 |
| `cells-e.pdf` | 39 | 23 | 0 | 21/23 |
| `letter.pdf` | 16 | 16 | 0 | 16/16 |
| `letter-c.pdf` | 16 | 16 | 0 | 16/16 |
| `letter-d.pdf` | 16 | 15 | 0 | 15/15 |
| `agreement.pdf` | 14 | 14 | 0 | 13/13 |
| `agreement-d.pdf` | 14 | 14 | 0 | 13/13 |
| `agreement-e.pdf` | 14 | 14 | 0 | 13/13 |
| `schedule.pdf` | 76 | 76 | 1 | 43/76 |
| `schedule-c.pdf` | 76 | 6 | 5 | 5/6 |
| `schedule-d.pdf` | 76 | 71 | 0 | 6/71 |
| `membership.pdf` | 13 | 12 | 0 | 9/12 |
| `membership-c.pdf` | 13 | 13 | 0 | 10/13 |
| `membership-e.pdf` | 13 | 13 | 1 | 10/13 |
| `survey.pdf` | 35 | 35 | 0 | 17/32 |
| `survey-d.pdf` | 35 | 34 | 0 | 16/31 |
| `survey-e.pdf` | 35 | 24 | 0 | 12/21 |
| `pass.pdf` | 10 | 6 | 0 | 6/6 |
| `pass-c.pdf` | 10 | 4 | 0 | 4/4 |
| `pass-e.pdf` | 10 | 6 | 0 | 6/6 |
| `half-filled.pdf` | 13 | 13 | 0 | 13/13 |
| `half-filled-c.pdf` | 13 | 13 | 0 | 13/13 |
| `half-filled-d.pdf` | 13 | 13 | 0 | 13/13 |
| `invoice.pdf` | 0 | 0 | 0 | 0/0 |
| `invoice-c.pdf` | 0 | 0 | 0 | 0/0 |
| `invoice-e.pdf` | 0 | 0 | 0 | 0/0 |
| `newsletter.pdf` | 0 | 0 | 2 | 0/0 |
| `newsletter-d.pdf` | 0 | 0 | 2 | 0/0 |
| `newsletter-e.pdf` | 0 | 0 | 1 | 0/0 |

In all: 195 of 216 found with 3 wrong on the clean ones, 302 of 432 with 9 wrong on the worn
ones. It did not reach the floors (95% and at most 1 wrong a page when clean, 90% and 2 when
worn) on `cells`, `membership`, `pass`, `newsletter`, `schedule-c` and `survey-e`.
