import type { PageText } from '../budget';

/**
 * Whether a page's text is something a model can read. Two kinds of page
 * are not, and a summary "of" them is invented:
 *
 * - a page with no words: a scan, or a scan whose only text is a page
 *   number or a stamp of digits;
 * - a page whose text layer is in an encoding the file does not explain (an
 *   old Arabic font with no Unicode table): it extracts as "W³?ÝUM0…" —
 *   Latin-1 marks, replacement characters, private-use codes. Measured on
 *   the corpus, 43% of such a law's characters are of those kinds; no
 *   readable file there passes 2%, and French or German prose, with its
 *   accented letters, stays under a tenth.
 *
 * Such pages are left out of what the model is given, and the answer says
 * which pages they were (`unreadPages`), with Scan & OCR offered.
 */

/** A character a readable text has few of: a Latin-1 mark or letter, a control code, the replacement character, a private-use code. */
function odd(code: number): boolean {
  if (code === 0x09 || code === 0x0a || code === 0x0d) return false;
  return code < 0x20 || (code >= 0x7f && code <= 0xff) || code === 0xfffd || (code >= 0xe000 && code <= 0xf8ff);
}
const SPACE = /\s/gu;
/** Under this many characters a share says nothing. */
const ENOUGH = 40;
/** The share of odd characters from which a page is taken for garbled. */
const GARBLED_SHARE = 0.25;

/** A text with at least one letter of any script. */
export function hasWords(text: string): boolean {
  return /\p{L}/u.test(text);
}

/** A text layer that is not the page's words: mostly marks no language is written in. */
export function garbled(text: string): boolean {
  const marks = text.replace(SPACE, '');
  if (marks.length < ENOUGH) return false;
  let count = 0;
  for (let at = 0; at < marks.length; at += 1) if (odd(marks.charCodeAt(at))) count += 1;
  return count / marks.length >= GARBLED_SHARE;
}

/** Text a model can be asked about. */
export function readable(text: string): boolean {
  return hasWords(text) && !garbled(text);
}

/** The pages with text to read, in order. */
export function readablePages(pages: readonly PageText[]): PageText[] {
  return pages.filter((page) => readable(page.text));
}

/** The pages a model was given nothing of, and whether any of them had a text layer that could not be read. */
export function unreadPages(pages: readonly PageText[]): { pages: number[]; garbled: boolean } {
  const unread = pages.filter((page) => !readable(page.text));
  return { pages: unread.map((page) => page.page), garbled: unread.some((page) => garbled(page.text)) };
}
