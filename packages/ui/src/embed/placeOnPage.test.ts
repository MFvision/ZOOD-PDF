import { Rotation, transformPosition } from '@embedpdf/models';
import { describe, expect, it } from 'vitest';
import { placeAt } from './placeOnPage';

describe('where on a page the view stands', () => {
  const size = { width: 595, height: 842 };
  /** EmbedPDF's own way to a point of a page that starts at (40, 1700), at a zoom of 1.5. */
  const wayTo = (rotation: Rotation) => (at: { x: number; y: number }) => {
    const to = transformPosition(size, at, rotation, 1.5);
    return { x: 40 + to.x, y: 1700 + to.y };
  };

  it('is the point EmbedPDF goes back to, in every turn of the page', () => {
    for (const rotation of [Rotation.Degree0, Rotation.Degree90, Rotation.Degree180, Rotation.Degree270]) {
      const place = placeAt({ x: 130, y: 2315 }, wayTo(rotation))!;
      const back = wayTo(rotation)(place);
      expect(back.x).toBeCloseTo(130);
      expect(back.y).toBeCloseTo(2315);
    }
    expect(placeAt({ x: 130, y: 2315 }, wayTo(Rotation.Degree0))).toEqual({ x: expect.closeTo(60), y: expect.closeTo(410) });
  });

  it('may lie above the page, when the page before it still shows', () => {
    expect(placeAt({ x: 40, y: 1400 }, wayTo(Rotation.Degree0))!.y).toBeCloseTo(-200);
  });

  it('is its start where a page whole on screen has one place for every point', () => {
    expect(placeAt({ x: 900, y: 0 }, () => ({ x: 900, y: 0 }))).toEqual({ x: 0, y: 0 });
  });

  it('is not known where there is no way', () => {
    expect(placeAt({ x: 0, y: 0 }, () => null)).toBeNull();
  });
});
