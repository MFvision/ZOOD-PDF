import { describe, expect, it } from 'vitest';
import { stripSpacing } from './pageStrip';

/** The pages that are in the window with page `at` in its middle, and the strip's whole length. */
function seen(widths: number[], window: number, at: number, margin = 10): number[] {
  const { lead, gap } = stripSpacing(widths, window, margin, 10);
  let from = margin + lead;
  const pages = widths.map((width) => {
    const page = { from, to: from + width };
    from += width + gap;
    return page;
  });
  const middle = (pages[at]!.from + pages[at]!.to) / 2;
  return pages.flatMap((page, index) => (page.to > middle - window / 2 && page.from < middle + window / 2 ? [index] : []));
}

describe('one page at a time: the distances of the strip', () => {
  it('leaves each page alone in the window, whatever the widths and however wide the window', () => {
    for (const widths of [[595, 595, 595, 595], [595, 842, 200, 842, 595], [200, 200, 1190]]) {
      for (const window of [600, 842, 1232, 2400, 5000]) {
        widths.forEach((width, at) => {
          if (width <= window) expect(seen(widths, window, at), `${widths.join()} in ${window}, page ${at + 1}`).toEqual([at]);
        });
      }
    }
  });

  it('puts the first and the last page in the middle, with no scrolling', () => {
    const { lead, gap, trail } = stripSpacing([595, 842, 200], 1200, 10, 10);
    expect(10 + lead + 595 / 2).toBe(600);
    expect(10 + trail + 200 / 2).toBe(600);
    expect(gap).toBeGreaterThan(500);
  });

  it('keeps EmbedPDF’s own distance where a page fills the window', () => {
    expect(stripSpacing([595, 595], 595, 10, 10)).toEqual({ lead: 0, gap: 10, trail: 0 });
    // Narrower than the page, which no fitted page is.
    expect(stripSpacing([595], 300, 10, 10)).toEqual({ lead: 0, gap: 10, trail: 0 });
    expect(stripSpacing([], 300, 10, 10)).toEqual({ lead: 0, gap: 10, trail: 0 });
  });
});
