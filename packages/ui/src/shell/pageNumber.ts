/**
 * What was typed into the page box, read as a page of a file with `total`
 * pages: the page, `'empty'` for nothing typed (put back without a word), or
 * `'out-of-range'` for a number outside 1..total or something that is not a
 * page number at all — which the box answers by showing the valid range,
 * instead of snapping back silently (feature sweep 2026-12-21, D8).
 */
export function readPageNumber(value: string, total: number): number | 'empty' | 'out-of-range' {
  const typed = value.trim();
  if (typed === '') return 'empty';
  // Arabic-Indic and Persian digits type the same page as ASCII ones.
  const page = Number(typed.replace(/[٠-٩۰-۹]/g, (digit) => String((digit.charCodeAt(0) - 0x660) % 0x90)));
  return Number.isInteger(page) && page >= 1 && page <= total ? page : 'out-of-range';
}
