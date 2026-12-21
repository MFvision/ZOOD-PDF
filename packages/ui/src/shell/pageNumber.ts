/**
 * A page number as a person types it: ASCII, Arabic-Indic (٠-٩) or Persian
 * (۰-۹) digits, with spaces around them. Null for anything else, and for a
 * number the file has no page for.
 */
export function parsePageNumber(text: string, total: number): number | null {
  const digits = text
    .trim()
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0));
  if (!/^\d{1,9}$/.test(digits)) return null;
  const page = Number(digits);
  return page >= 1 && page <= total ? page : null;
}
