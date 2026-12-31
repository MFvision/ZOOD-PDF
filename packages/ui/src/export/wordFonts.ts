/**
 * The faces of a Word document: their names as Word knows them, and the table
 * that tells Word what kind each is. PowerPoint's names are Word's.
 */

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Installed with Word on Windows and macOS, with Arabic and Latin letters alike. */
export const DOCX_FONT = 'Arial';

function xmlAttribute(text: string): string {
  return text.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));
}

/**
 * Families whose names run words together on purpose: read from a
 * PostScript name a word at a time, they come back spaced ("Deja Vu Sans"),
 * and Word, which knows them unspaced, would set another face.
 */
const JOINED: readonly [RegExp, string][] = [
  [/^Deja Vu\b/, 'DejaVu'],
  [/^Open Symbol$/, 'OpenSymbol'],
  [/^Free (Sans|Serif|Mono)\b/, 'Free$1'],
  [/^Te X Gyre\b/, 'TeX Gyre'],
  [/^Tex Gyre\b/, 'TeX Gyre'],
];

/** The family as Word knows it. */
export function wordFamily(family: string): string {
  let out = family.trim();
  for (const [pattern, joined] of JOINED) out = out.replace(pattern, joined);
  return out;
}

/** Word's kind of a family, from its name: what it sets instead when the family is not installed. */
export function fontKind(family: string): { family: 'roman' | 'swiss' | 'modern'; alt: string } {
  const name = family.toLowerCase();
  if (/mono|courier|consolas|menlo|code/.test(name)) return { family: 'modern', alt: 'Courier New' };
  if (/sans|grotesk|gothic/.test(name)) return { family: 'swiss', alt: 'Arial' };
  if (/serif|times|roman|georgia|garamond|cambria|antiqua|palatino|minion|baskerville|caslon|bodoni|didot|book|amiri|naskh|traditional|majalla|lotus|mitra|badr|scheherazade/.test(name)) {
    return { family: 'roman', alt: 'Times New Roman' };
  }
  return { family: 'swiss', alt: 'Arial' };
}

/**
 * `word/fontTable.xml`: each family the document sets, with its kind and a
 * face to stand in for it. Without it Word sets a family it does not have
 * in a serif, whatever the family looked like.
 */
export function fontTableXml(families: Iterable<string>): string {
  const fonts = [...new Set([DOCX_FONT, ...families])]
    .map((name) => {
      const kind = fontKind(name);
      const alt = kind.alt !== name ? `<w:altName w:val="${xmlAttribute(kind.alt)}"/>` : '';
      return `<w:font w:name="${xmlAttribute(name)}">${alt}<w:charset w:val="00"/><w:family w:val="${kind.family}"/><w:pitch w:val="${kind.family === 'modern' ? 'fixed' : 'variable'}"/></w:font>`;
    })
    .join('');
  return `${DECLARATION}<w:fonts xmlns:w="${W}">${fonts}</w:fonts>`;
}
