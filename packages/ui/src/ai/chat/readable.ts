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

/** Characters a readable text has few of: Latin-1 marks and letters, control codes, the replacement character, private-use codes. */
const ODD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u00FF\uFFFD\uE000-\uF8FF]/gu;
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
  const odd = marks.match(ODD)?.length ?? 0;
  return odd / marks.length >= GARBLED_SHARE;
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
