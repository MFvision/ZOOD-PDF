import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EditFontId } from './editFont';
import { FACE_COVERAGE } from './faceCoverage';
import { closestBundled, faceFor, fontForNewText, fontUsedFor, lettersMissing } from './fontMatch';

const FILES: Record<EditFontId, string> = { amiri: 'Amiri-Regular', cairo: 'Cairo-Variable', inter: 'Inter-Variable' };

/** The characters a font file says it has: its `cmap`, formats 4 and 12. */
function charactersOf(name: string): Set<number> {
  const bytes = readFileSync(new URL(`../../public/fonts/${name}.ttf`, import.meta.url));
  const found = new Set<number>();
  let cmap = 0;
  for (let n = 0; n < bytes.readUInt16BE(4); n += 1) {
    if (bytes.toString('latin1', 12 + n * 16, 16 + n * 16) === 'cmap') cmap = bytes.readUInt32BE(20 + n * 16);
  }
  for (let n = 0; n < bytes.readUInt16BE(cmap + 2); n += 1) {
    const at = cmap + bytes.readUInt32BE(cmap + 8 + n * 8);
    const format = bytes.readUInt16BE(at);
    if (format === 12) {
      for (let group = 0; group < bytes.readUInt32BE(at + 12); group += 1) {
        const [first, last] = [bytes.readUInt32BE(at + 16 + group * 12), bytes.readUInt32BE(at + 20 + group * 12)];
        for (let code = first; code <= last; code += 1) found.add(code);
      }
    } else if (format === 4) {
      const size = bytes.readUInt16BE(at + 6);
      for (let segment = 0; segment < size; segment += 2) {
        const [last, first] = [bytes.readUInt16BE(at + 14 + segment), bytes.readUInt16BE(at + 16 + size + segment)];
        const delta = bytes.readUInt16BE(at + 16 + size * 2 + segment);
        const range = at + 16 + size * 3 + segment;
        const offset = bytes.readUInt16BE(range);
        for (let code = first; code <= last && code !== 0xffff; code += 1) {
          const glyph = offset === 0 ? code + delta : bytes.readUInt16BE(range + offset + (code - first) * 2);
          if (glyph & 0xffff) found.add(code);
        }
      }
    }
  }
  return found;
}

describe('what the carried faces can write', () => {
  it.each(Object.entries(FILES))('%s: the list is what its file has (scripts/fonts/coverage.py)', (face, name) => {
    const listed = FACE_COVERAGE[face as EditFontId].split(',').flatMap((run) => {
      const [first = 0, last = first] = run.split('-').map((code) => parseInt(code, 16));
      return Array.from({ length: last - first + 1 }, (_, n) => first + n);
    });
    expect(listed).toEqual([...charactersOf(name)].sort((a, b) => a - b));
  });

  it('keeps the chosen face wherever it has the letters', () => {
    for (const face of ['amiri', 'cairo', 'inter'] as const) expect(faceFor(face, 'Invoice 2026, 50%')).toBe(face);
    for (const face of ['amiri', 'cairo'] as const) expect(faceFor(face, 'فاتورة رقم ٥٠، مُعتمَدة')).toBe(face);
    expect(faceFor('inter', '')).toBe('inter');
  });

  it('gives words the chosen face lacks to one that has them', () => {
    expect(faceFor('inter', 'معتمد من الإدارة')).toBe('cairo');
    expect(faceFor('inter', 'Invoice فاتورة')).toBe('cairo');
    expect(faceFor('inter', '٢٠٢٦')).toBe('cairo');
    expect(faceFor('amiri', 'Договор')).toBe('inter');
    expect(faceFor('cairo', 'Συμφωνία')).toBe('inter');
    // Sindhi's letters are in Amiri alone.
    expect(faceFor('cairo', 'ڀاڱو')).toBe('amiri');
    // And for text that is to keep its look, with nothing chosen.
    expect(closestBundled({ family: 'Times', weight: 400, italic: false, kind: 'serif' }, 'Договор')).toBe('inter');
    expect(fontForNewText('inter', 'معتمد')).toBe('cairo');
  });

  it('a sign no face has changes nothing, and is counted', () => {
    expect(faceFor('inter', 'Done 🎉')).toBe('inter');
    expect(lettersMissing('inter', 'Done 🎉🎉')).toBe(1);
    expect(faceFor('inter', 'تم 🎉')).toBe('cairo');
  });

  it('says what was used', () => {
    expect(fontUsedFor('inter', 'cairo', 'معتمد')).toEqual({ source: 'instead', name: 'Cairo', wanted: 'Inter' });
    expect(fontUsedFor('inter', 'inter', 'Approved')).toEqual({ source: 'new', name: 'Inter', wanted: 'Inter' });
    expect(fontUsedFor('auto', 'inter', '🎉')).toEqual({ source: 'new', name: 'Inter', wanted: null, missing: true });
  });
});
