/** The words as they are compared: small letters, one alef, Western figures, no marks. The point in "2.5" is kept. */
export function flat(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[٠-٩]/g, (figure) => String(figure.charCodeAt(0) - 0x660))
    .replace(/٫/g, '.')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/['’]/g, ' ')
    .replace(/[?؟!،,;:"«»“”]+|\.(?!\d)/g, ' ')
    .replace(/(\d)(?=[a-zء-ي])/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
}
