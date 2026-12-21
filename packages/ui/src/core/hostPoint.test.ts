import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pagePoint, pagePointOf } from './hostPoint';
import { dropTargetAt } from '../sort/stow';
import { RING_SIZE, hitRing, toRing } from '../quick/ringGeometry';

/**
 * docs/testing/regressions.md, entry 1: the tile lit under a dragged file
 * was not the one under the pointer. These fail if a host position reaches
 * the page in any pixels but the page's own.
 */

describe('a position from the host, in the page’s own pixels', () => {
  it('is kept when the host and the page agree on the scale', () => {
    for (const scale of [1, 1.25, 1.5, 2, 3]) {
      expect(pagePoint({ x: 150, y: 200, scale }, scale)).toEqual({ x: 150, y: 200 });
    }
  });

  it('is kept when the system gave the page’s own units (a Mac: scale 0)', () => {
    for (const ratio of [1, 2, 3]) {
      expect(pagePoint({ x: 150, y: 200, scale: 0 }, ratio)).toEqual({ x: 150, y: 200 });
      expect(pagePoint({ x: 150, y: 200 }, ratio)).toEqual({ x: 150, y: 200 });
      expect(pagePoint({ x: 150, y: 200, scale: null }, ratio)).toEqual({ x: 150, y: 200 });
    }
  });

  it('is made again with the page’s ratio when the host divided by another', () => {
    // The pointer is 300 real pixels in. The host took the window for 100%
    // and sent 300; the page is drawn at 200%, where that is 150.
    expect(pagePoint({ x: 300, y: 400, scale: 1 }, 2)).toEqual({ x: 150, y: 200 });
    // The other way: the host divided by 2, the page is drawn at 100%.
    expect(pagePoint({ x: 150, y: 200, scale: 2 }, 1)).toEqual({ x: 300, y: 400 });
    // 150% against 125%.
    const at = pagePoint({ x: 100, y: 100, scale: 1.5 }, 1.25);
    expect(at.x).toBeCloseTo(120);
    expect(at.y).toBeCloseTo(120);
  });

  it('keeps the host’s own when the page has no sound ratio, or the scale is not one', () => {
    for (const ratio of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, null]) {
      expect(pagePoint({ x: 150, y: 200, scale: 2 }, ratio)).toEqual({ x: 150, y: 200 });
    }
    for (const scale of [-2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(pagePoint({ x: 150, y: 200, scale }, 2)).toEqual({ x: 150, y: 200 });
    }
  });

  it('leaves "nowhere" nowhere', () => {
    expect(pagePoint({ x: -1, y: -1, scale: 2 }, 1)).toEqual({ x: -1, y: -1 });
  });

  it('reads the drop panel’s pointer, sent as a list', () => {
    expect(pagePointOf([300, 400, 1], 2)).toEqual({ x: 150, y: 200 });
    expect(pagePointOf([300, 400], 2)).toEqual({ x: 300, y: 400 });
  });
});

/**
 * A panel of three tiles in a row, each 200 CSS pixels wide from x = 30, as
 * the browser lays them out: in the order given left to right, or from the
 * right in Arabic.
 */
function panel(dir: 'ltr' | 'rtl') {
  const order = ['tile:web', 'tile:send', 'tile:print'];
  const row = dir === 'rtl' ? [...order].reverse() : order;
  const elementFromPoint = (x: number, y: number) => {
    if (y < 80 || y >= 200) return null;
    const at = Math.floor((x - 30) / 200);
    const id = x >= 30 ? row[at] : undefined;
    if (!id) return null;
    const tile = { dataset: { drop: id } };
    return { closest: () => tile } as unknown as Element;
  };
  return { elementFromPoint };
}

describe('the tile under a dragged file', () => {
  // The middle of each tile, in CSS pixels, left to right.
  const middles = [130, 330, 530];

  for (const ratio of [1, 2]) {
    it(`is the one under the pointer, left to right, at devicePixelRatio ${ratio}`, () => {
      const doc = panel('ltr');
      // Windows: the host divided real pixels by the window's scale.
      expect(middles.map((x) => dropTargetAt({ x, y: 120, scale: ratio }, doc, ratio))).toEqual(['tile:web', 'tile:send', 'tile:print']);
      // A Mac: points, nothing divided.
      expect(middles.map((x) => dropTargetAt({ x, y: 120, scale: 0 }, doc, ratio))).toEqual(['tile:web', 'tile:send', 'tile:print']);
    });

    it(`is the one under the pointer in Arabic, from the right, at devicePixelRatio ${ratio}`, () => {
      const doc = panel('rtl');
      expect(middles.map((x) => dropTargetAt({ x, y: 120, scale: ratio }, doc, ratio))).toEqual(['tile:print', 'tile:send', 'tile:web']);
      expect(middles.map((x) => dropTargetAt({ x, y: 120, scale: 0 }, doc, ratio))).toEqual(['tile:print', 'tile:send', 'tile:web']);
    });

    it(`is still the one under the pointer when the host took another scale, at devicePixelRatio ${ratio}`, () => {
      // The host divided by `wrong`; the pointer is really over each middle.
      const wrong = ratio === 1 ? 2 : 1;
      for (const dir of ['ltr', 'rtl'] as const) {
        const doc = panel(dir);
        const want = dir === 'ltr' ? ['tile:web', 'tile:send', 'tile:print'] : ['tile:print', 'tile:send', 'tile:web'];
        const sent = middles.map((x) => ({ x: (x * ratio) / wrong, y: (120 * ratio) / wrong, scale: wrong }));
        expect(sent.map((at) => dropTargetAt(at, doc, ratio))).toEqual(want);
      }
    });
  }

  it('is none off the tiles, and none for "nowhere"', () => {
    const doc = panel('ltr');
    expect(dropTargetAt({ x: 10, y: 120, scale: 2 }, doc, 2)).toBeNull();
    expect(dropTargetAt({ x: 130, y: 20, scale: 2 }, doc, 2)).toBeNull();
    expect(dropTargetAt({ x: -1, y: -1, scale: 2 }, doc, 1)).toBeNull();
  });
});

describe('the ring’s tool under a dragged file', () => {
  it('is the same tool whatever scale the host took, at devicePixelRatio 1 and 2', () => {
    // The pointer over the right-hand tool (2 of 8) of a ring that fills its window.
    for (const ratio of [1, 2]) {
      for (const scale of [1, 2, 0]) {
        const side = RING_SIZE; // the window's width in CSS pixels
        const real = { x: (side / 2 + 97) * ratio, y: (side / 2) * ratio };
        const by = scale || ratio; // a Mac (0) gives the page's own units
        const at = toRing({ x: real.x / by, y: real.y / by, scale }, side, ratio);
        expect(hitRing(at.x, at.y, 8)).toEqual({ kind: 'segment', index: 2 });
      }
    }
  });
});

describe('every listener of a host position', () => {
  const source = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

  it('goes through the one helper', () => {
    // The main window's drop targets.
    const host = source('./host-tauri.ts');
    expect(host.match(/pagePoint\(\{ x, y, scale \}\)/g)).toHaveLength(2);
    // The drop panel: the lit tile and the tile files are let go on.
    expect(source('../sort/stow.ts')).toMatch(/const \{ x, y \} = pagePoint\(at, ratio\);\s+if \(x < 0 \|\| y < 0\) return null;\s+const element = doc\.elementFromPoint\(x, y\);/);
    const zone = source('../sort/DropZone.tsx');
    expect(zone).not.toMatch(/elementFromPoint/);
    expect(zone).toMatch(/pointer\.current = \{ x, y, scale \}/);
    expect(zone).toMatch(/dropTargetAt\(dropped\)/);
    // The ring.
    expect(source('../quick/ringGeometry.ts')).toMatch(/const at = pagePoint\(host, ratio\);/);
    const ring = source('../quick/Ring.tsx');
    expect(ring.match(/hitAt\(toRing\(at, side\(\)\)\)/g)).toHaveLength(2);
    // The file's flight to the phone.
    expect(source('../remote/Arrival.tsx')).toMatch(/pagePoint\(arrived\.from\)/);
  });
});
