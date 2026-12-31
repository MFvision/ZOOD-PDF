import { describe, expect, it } from 'vitest';
import { inkAlone, inkOf, ownInk, paperOf, paperOver, pieceOf } from './pageInk';
import type { Colour, PixelBox, Pixels } from './pageInk';

const WHITE: Colour = [255, 255, 255];

/** A row of colours, one pixel each. */
const row = (colours: readonly Colour[]): Pixels => ({
  data: new Uint8ClampedArray(colours.flatMap(([r, g, b]) => [r, g, b, 255])),
  width: colours.length,
  height: 1,
});
const all = (pixels: Pixels) => new Uint8Array(pixels.width * pixels.height).fill(1);

/** A piece of a page as a picture in letters: `.` is paper, anything else ink. */
function drawn(rows: readonly string[], paper: Colour = WHITE, ink: Colour = [0, 0, 0]): Pixels {
  const [width, height] = [rows[0]!.length, rows.length];
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((line, y) => [...line].forEach((one, x) => data.set([...(one === '.' ? paper : ink), 255], (y * width + x) * 4)));
  return { data, width, height };
}

describe('the piece of a page a block is on', () => {
  const sheet = { width: 793.7, height: 1122.5 };
  const round = { up: 2, down: 2, across: 2 };

  it('is cut at whole canvas pixels, so that it covers the page exactly where it came from', () => {
    for (const dpr of [1, 1.25, 1.5, 2, 3]) {
      const canvas = { width: Math.round(sheet.width * dpr), height: Math.round(sheet.height * dpr) };
      const block = { x: 118.4, y: 1056.3, width: 96.2, height: 22.7 };
      const piece = pieceOf(block, canvas, sheet, round)!;
      const [perX, perY] = [canvas.width / sheet.width, canvas.height / sheet.height];
      for (const value of Object.values(piece.from)) expect(Number.isInteger(value)).toBe(true);
      expect(piece.at.x * perX).toBeCloseTo(piece.from.x, 6);
      expect(piece.at.y * perY).toBeCloseTo(piece.from.y, 6);
      expect(piece.at.width * perX).toBeCloseTo(piece.from.width, 6);
      // All of the block is in it.
      expect(piece.at.x).toBeLessThanOrEqual(block.x);
      expect(piece.at.x + piece.at.width).toBeGreaterThanOrEqual(block.x + block.width);
      expect(piece.at.y).toBeLessThanOrEqual(block.y);
      expect(piece.at.y + piece.at.height).toBeGreaterThanOrEqual(block.y + block.height);
    }
  });

  it('goes as far round it as it is asked to', () => {
    const canvas = { width: 1000, height: 1000 };
    const { from } = pieceOf({ x: 100, y: 200, width: 50, height: 20 }, canvas, canvas, { up: 5, down: 9, across: 3 })!;
    expect(from).toEqual({ x: 97, y: 195, width: 56, height: 34 });
  });

  it('is what there is of a block at the edge of the page, and nothing of one that is off it', () => {
    const canvas = { width: 794, height: 1123 };
    const piece = pieceOf({ x: -10, y: -5, width: 40, height: 20 }, canvas, sheet, round)!;
    expect(piece.from).toMatchObject({ x: 0, y: 0 });
    expect(pieceOf({ x: 900, y: 10, width: 40, height: 20 }, canvas, sheet, round)).toBeNull();
    // A page let go of to save memory has an empty canvas.
    expect(pieceOf({ x: 10, y: 10, width: 40, height: 20 }, { width: 0, height: 0 }, sheet, round)).toBeNull();
  });
});

describe('the paper round the words', () => {
  it('is known by its edge, not by the letters', () => {
    const [width, height] = [40, 12];
    const page = (paper: readonly number[], ink: readonly number[], grain = 0) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i += 1) {
        const [x, y] = [i % width, Math.floor(i / width)];
        const letter = y > 2 && y < 9 && x % 3 !== 0;
        const colour = letter || (y === 0 && x < 5) ? ink : paper.map((c) => c - ((x * 7 + y * 3) % (grain + 1)));
        data.set([...colour, 255], i * 4);
      }
      return paperOf({ data, width, height }, { x0: 0, y0: 0, x1: width, y1: height });
    };
    expect(page([255, 255, 255], [0, 0, 0])).toEqual([255, 255, 255]);
    // White words on a dark band.
    expect(page([20, 40, 90], [255, 255, 255])).toEqual([20, 40, 90]);
    // A scan's paper, with its grain.
    const cream = page([238, 230, 210], [40, 40, 40], 5);
    [238, 230, 210].forEach((c, n) => expect(Math.abs(cream[n]! - c)).toBeLessThanOrEqual(5));
    expect(paperOf({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, { x0: 0, y0: 0, x1: 9, y1: 9 })).toEqual(WHITE);
  });

  it('is that of the band they are on, where the piece reaches past it', () => {
    const band: Colour = [20, 40, 90];
    const pixels = drawn(['..........', '##########', '##########', '##########', '..........', '..........'], WHITE, band);
    expect(paperOf(pixels, { x0: 1, y0: 1, x1: 9, y1: 4 })).toEqual(band);
    expect(paperOf(pixels, { x0: 0, y0: 0, x1: 10, y1: 6 })).toEqual(WHITE);
  });
});

describe('whose ink it is', () => {
  /** The rows of `rows` with only the words' own ink left. Their letters fill `words`, and those beside `others`; a letter is 10 px. */
  const kept = (rows: readonly string[], words: PixelBox, others: readonly PixelBox[] = []) => {
    const own = ownInk(drawn(rows), WHITE, { box: words, letters: words }, others.map((box) => ({ box, letters: box })), 10);
    const width = rows[0]!.length;
    return rows.map((line, y) => [...line].map((one, x) => (own[y * width + x] ? one : '.')).join(''));
  };

  it('a tail that hangs out of the box is the letter’s to its end, and the dots under it are too', () => {
    const word = [
      '....................',
      '...a.......bbbb.....',
      '...a......b....b....',
      '...aaaaaaaa.....b...',
      '................b...',
      '..........b....b....',
      '...........bbbb.....',
      '....................',
      '............d.d.....',
      '....................',
    ];
    // The box ends at the line the letters stand on, as the core has it.
    expect(kept(word, { x0: 2, y0: 1, x1: 18, y1: 4 })).toEqual(word);
  });

  it('a rule that runs on past the words stays, above, below and beside them', () => {
    const form = [
      '|...................',
      '|..aa..bb...........',
      '|..aa..bb...........',
      '|...................',
      '--------------------',
      '|...................',
    ];
    expect(kept(form, { x0: 2, y0: 1, x1: 12, y1: 5 })).toEqual([
      '....................',
      '...aa..bb...........',
      '...aa..bb...........',
      '....................',
      '....................',
      '....................',
    ]);
  });

  it('a frame round the words stays', () => {
    const framed = [
      '....................',
      '..################..',
      '..#..............#..',
      '..#...aa...bb....#..',
      '..#...aa...bb....#..',
      '..#..............#..',
      '..################..',
      '....................',
    ];
    const only = kept(framed, { x0: 5, y0: 3, x1: 14, y1: 5 });
    expect(only.join('')).not.toContain('#');
    expect(only[3]).toBe('......aa...bb.......');
  });

  it('the words beside stay, though they are as near', () => {
    const lines = [
      '....................',
      '...aaa...aaa........',
      '...aaa...aaa........',
      '...a.x..............',
      '....................',
      '..........o.........',
      '....................',
      '...bbb...bbb........',
      '...bbb...bbb........',
      '....................',
    ];
    const [over, under] = [{ x0: 2, y0: 1, x1: 14, y1: 3 }, { x0: 2, y0: 7, x1: 14, y1: 9 }];
    // A mark between two lines belongs to the one it is nearest to: a dot under the first, a hamza over the second.
    expect(kept(lines, over, [under])).toEqual([...lines.slice(0, 4), ...lines.slice(4).map((line) => '.'.repeat(line.length))]);
    expect(kept(lines, under, [over])).toEqual([...lines.slice(0, 5).map((line) => '.'.repeat(line.length)), ...lines.slice(5)]);
  });

  it('letters that stand on a rule, and tails that cross it, leave it where it is', () => {
    const onRule = [
      '....................',
      '....a....b..........',
      '....a....b..........',
      '....a....b..........',
      '--------------------',
      '.........b..........',
      '.........b..........',
      '....................',
    ];
    expect(kept(onRule, { x0: 3, y0: 1, x1: 11, y1: 4 })).toEqual([
      '....................',
      '....a....b..........',
      '....a....b..........',
      '....a....b..........',
      '.........-..........',
      '.........b..........',
      '.........b..........',
      '....................',
    ]);
  });

  it('letters joined to something larger are taken as far as the box goes', () => {
    const onPicture = [
      '....................',
      '....a....b..........',
      '....a....b..........',
      '#################...',
      '#################...',
      '#################...',
    ];
    expect(kept(onPicture, { x0: 3, y0: 1, x1: 11, y1: 4 })).toEqual([
      '....................',
      '....a....b..........',
      '....a....b..........',
      '...########.........',
      '....................',
      '....................',
    ]);
  });

  it('what is no text on plain paper is taken as it is, box and all', () => {
    // Every other pixel ink: more strokes than any text has.
    const [width, height] = [1200, 400];
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let n = 0; n < width * height; n += 1) if ((n + Math.floor(n / width)) % 2 === 0) data.fill(0, n * 4, n * 4 + 3);
    const box = { x0: 100, y0: 100, x1: 300, y1: 200 };
    const own = ownInk({ data, width, height }, WHITE, { box, letters: box }, [], 10);
    expect(own.reduce((sum, one) => sum + one, 0)).toBe(200 * 100);
  });

  it('is nothing where there is nothing, and of a box that is off the piece', () => {
    expect(kept(['.....', '.....'], { x0: 0, y0: 0, x1: 5, y1: 2 })).toEqual(['.....', '.....']);
    expect(kept(['.....', '..a..', '.....'], { x0: 40, y0: 40, x1: 50, y1: 50 }, [{ x0: 0, y0: 0, x1: 5, y1: 3 }])[1]).toBe('.....');
    const none = { x0: 0, y0: 0, x1: 0, y1: 0 };
    expect(ownInk({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, WHITE, { box: none, letters: none }, [], 10)).toHaveLength(0);
  });
});

describe('the ink by itself', () => {
  it('laid back on its paper it is what was there, whatever the paper', () => {
    const shades: Colour[] = [[255, 255, 255], [0, 0, 0], [120, 120, 120], [200, 30, 30], [250, 252, 255], [20, 40, 160]];
    for (const paper of [[255, 255, 255], [240, 232, 210], [18, 42, 90], [0, 0, 0]] as Colour[]) {
      const pixels = row([...shades, paper]);
      inkAlone(pixels, paper, all(pixels));
      // The paper itself is clear.
      expect(pixels.data.at(-1)).toBe(0);
      shades.forEach((was, n) => {
        const solid = pixels.data[n * 4 + 3]! / 255;
        was.forEach((channel, c) => {
          expect(Math.abs(pixels.data[n * 4 + c]! * solid + paper[c]! * (1 - solid) - channel)).toBeLessThanOrEqual(2);
        });
      });
    }
  });

  it('leaves what is not the words’ behind, and the cover hides the words and nothing else', () => {
    const cream: Colour = [240, 232, 210];
    const [words, cover] = [row([[0, 0, 0], cream, [0, 0, 0], cream]), row([[0, 0, 0], cream, [0, 0, 0], cream])];
    const own = Uint8Array.from([1, 0, 0, 0]);
    inkAlone(words, cream, own);
    expect([3, 7, 11, 15].map((at) => words.data[at])).toEqual([255, 0, 0, 0]);
    paperOver(cover, cream, own);
    // A pixel wider than the ink, so that no hair of it shows at the edge.
    expect([...cover.data.slice(0, 8)]).toEqual([...cream, 255, ...cream, 255]);
    expect([11, 15].map((at) => cover.data[at])).toEqual([0, 0]);
  });

  it('a canvas that was never drawn stays clear', () => {
    const pixels: Pixels = { data: new Uint8ClampedArray(16), width: 2, height: 2 };
    inkAlone(pixels, paperOf(pixels, { x0: 0, y0: 0, x1: 2, y1: 2 }), all(pixels));
    expect([...pixels.data].every((value) => value === 0)).toBe(true);
  });
});

describe('the colour the words are written in', () => {
  const colour = (colours: Colour[], paper = WHITE) => {
    const pixels = row(colours);
    return inkOf(pixels, paper, all(pixels));
  };

  it('is that of their middle, and not of their soft edges', () => {
    // A thin letter: more of it is edge than ink.
    expect(colour([WHITE, [160, 160, 160], [0, 0, 0], [160, 160, 160], [90, 90, 90], WHITE])).toEqual([0, 0, 0]);
    // Grey words are grey, though nothing on the page is darker.
    expect(colour([WHITE, [150, 150, 150], [150, 150, 150], [220, 220, 220]])).toEqual([150, 150, 150]);
    // White words on a dark heading.
    expect(colour([[20, 40, 80], [255, 255, 255], [255, 255, 255]], [20, 40, 80])).toEqual([255, 255, 255]);
  });

  it('is the one most of them have', () => {
    const navy: Colour = [20, 30, 90];
    expect(colour([navy, navy, navy, [200, 20, 20], WHITE])).toEqual(navy);
  });

  it('is not told by bare paper, nor by its grain, nor by what is not theirs', () => {
    expect(colour([WHITE, WHITE])).toBeNull();
    expect(colour([[250, 249, 246], [244, 243, 240]], [250, 249, 246])).toBeNull();
    expect(colour([])).toBeNull();
    const pixels = row([[0, 0, 0], [200, 20, 20]]);
    expect(inkOf(pixels, WHITE, Uint8Array.from([0, 1]))).toEqual([200, 20, 20]);
  });
});
