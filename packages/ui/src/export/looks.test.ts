import { describe, expect, it } from 'vitest';
import type { TextRunData } from '../core/types';
import { cellRuns, joinedRuns, mainLook, near, outlinedRuns, outlineOf, ownRuns, readable, readableRuns, shownColor, styledPieces } from './looks';

const arial = { family: 'Arial', weight: 400, italic: false };
const bold = { ...arial, weight: 700 };

function run(from: number, to: number, own: Partial<TextRunData> = {}): TextRunData {
  return { from, to, size: 12, font: arial, color: '000000', ...own };
}

describe('words of another look', () => {
  const main = { font: arial, size: 12, color: '000000' };

  it('says only what differs from the rest of the paragraph', () => {
    const line = { text: 'pay 300 now', runs: [run(0, 4), run(4, 7, { font: bold, color: 'C00000' }), run(7, 11)] };
    expect(ownRuns(line, main)).toEqual([{ from: 4, to: 7, look: { font: bold, color: 'C00000' } }]);
  });

  it('gives words the line under them and the line through them, and a whole line its own', () => {
    const line = { text: 'by noon not Friday', runs: [run(0, 3), run(3, 7, { underline: true }), run(7, 12), run(12, 18, { strike: true })] };
    expect(ownRuns(line, main)).toEqual([
      { from: 3, to: 7, look: { underline: true } },
      { from: 12, to: 18, look: { strike: true } },
    ]);
    const all = { text: 'Terms', runs: [run(0, 5, { underline: true })] };
    expect(ownRuns(all, main)).toEqual([{ from: 0, to: 5, look: { underline: true } }]);
  });

  it('counts from the first letter, not from the spaces before it', () => {
    const line = { text: '  pay 300 ', runs: [run(0, 6), run(6, 10, { font: bold })] };
    expect(ownRuns(line, main)).toEqual([{ from: 4, to: 7, look: { font: bold } }]);
  });

  it('never cuts an Arabic word in two: its letters would come apart', () => {
    const text = 'هذا كلام';
    // Most of the second word is bold.
    const runs = ownRuns({ text, runs: [run(0, 5), run(5, 8, { font: bold })] }, main);
    expect(runs).toEqual([{ from: 4, to: 8, look: { font: bold } }]);
    // Most of it is plain.
    expect(ownRuns({ text, runs: [run(0, 7), run(7, 8, { font: bold })] }, main)).toEqual([]);
  });

  it('joins a stretch broken over two lines, and only when it is one', () => {
    const lines = [
      { text: 'then crimson', links: [], runs: [run(0, 5), run(5, 12, { color: 'C00000' })] },
      { text: 'words here', links: [], runs: [run(0, 5, { color: 'C00000' }), run(5, 10)] },
    ];
    expect(joinedRuns(lines, main)).toEqual([{ from: 5, to: 18, look: { color: 'C00000' } }]);
    const [first, second] = lines as [(typeof lines)[0], (typeof lines)[0]];
    second.runs = [run(0, 5, { font: bold }), run(5, 10)];
    expect(joinedRuns([first, second], main)).toEqual([
      { from: 5, to: 12, look: { color: 'C00000' } },
      { from: 13, to: 18, look: { font: bold } },
    ]);
  });

  it('finds a cell’s stretches in the text the core put together, in order', () => {
    const lines = [
      { text: 'due 5', runs: [run(0, 4), run(4, 5, { font: bold })] },
      { text: 'paid 5', runs: [run(0, 5), run(5, 6, { color: 'C00000' })] },
    ];
    expect(cellRuns('due 5 paid 5', lines, main)).toEqual([
      { from: 4, to: 5, look: { font: bold } },
      { from: 11, to: 12, look: { color: 'C00000' } },
    ]);
    // Text that is not there is not styled somewhere else.
    expect(cellRuns('other', lines, main)).toEqual([]);
  });

  it('takes what most letters are set in, the raised ones aside', () => {
    const line = { text: 'm2222', runs: [run(0, 1), run(1, 5, { size: 7, raised: 1 as const })] };
    expect(mainLook([line])).toMatchObject({ font: arial, size: 12 });
    expect(ownRuns(line, main)).toEqual([{ from: 1, to: 5, look: { raised: 1 } }]);
  });

  it('cuts text where links and looks start and end', () => {
    expect(styledPieces('abcdef', [{ from: 1, to: 4, uri: 'https://a.example' }], [{ from: 3, to: 5, look: { size: 9 } }])).toEqual([
      { text: 'a' },
      { text: 'bc', uri: 'https://a.example' },
      { text: 'd', uri: 'https://a.example', look: { size: 9 } },
      { text: 'e', look: { size: 9 } },
      { text: 'f' },
    ]);
  });

  it('says what the line round letters is, and when nothing but it is seen', () => {
    // LibreOffice's "Outline": white inside, on white paper. A browser's white words with a black edge, on navy.
    expect(outlineOf('FFFFFF', '000000', 'FDFDFD')).toEqual({ color: '000000', hollow: true, fill: 'FFFFFF' });
    expect(outlineOf('FFFFFF', '000000', '0B1B4A')).toEqual({ color: '000000', hollow: false });
    // Not filled at all.
    expect(outlineOf('C21807', 'C21807', 'FFFFFF')).toEqual({ color: 'C21807', hollow: true });
    // An edge in the colour of the page is not seen.
    expect(outlineOf('000000', 'FFFFFF', 'FFFFFF')).toBeUndefined();
    const hollow = { color: 'FFFFFF', outline: '000000' };
    const line = { text: 'one two', runs: [run(0, 4), run(4, 7, hollow)] };
    expect(mainLook([line])).not.toHaveProperty('outline');
    const own = outlinedRuns(ownRuns(line, main), main, 'FFFFFF');
    expect(own).toEqual([{ from: 4, to: 7, look: { color: 'FFFFFF', outline: { color: '000000', hollow: true, fill: 'FFFFFF' } } }]);
    expect(readableRuns(own)).toEqual(own);
    // And a plain word among outlined ones.
    const most = mainLook([{ text: 'ab three', runs: [run(0, 3), run(3, 8, hollow)] }]);
    expect(most).toMatchObject({ color: 'FFFFFF', outline: '000000' });
    expect(ownRuns({ text: 'ab three', runs: [run(0, 3), run(3, 8, hollow)] }, most)).toEqual([{ from: 0, to: 3, look: { color: '000000', outline: null } }]);
  });

  it('never leaves words in a colour that cannot be read on what is behind them', () => {
    expect(near('C00000', 'C80808')).toBe(true);
    expect(readable('FFFFFF')).toBe(false);
    expect(readable('FFFFFF', '1F4E79')).toBe(true);
    expect(readableRuns([{ from: 0, to: 1, look: { color: 'FFFFFF' } }])[0]!.look.color).toBe('000000');
    expect(shownColor(undefined, 'FFFFFF')).toBe('000000');
    expect(shownColor(undefined, 'FFFFFF', '1F4E79')).toBe('FFFFFF');
    // As the page shows it, spelt as the file says it when they agree.
    expect(shownColor('BE0305', 'C00000')).toBe('C00000');
    expect(shownColor('112233', 'C00000')).toBe('112233');
  });
});
