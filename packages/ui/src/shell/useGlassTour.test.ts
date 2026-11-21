import { describe, expect, it } from 'vitest';
import { tourSteps } from './useGlassTour';

describe("a trial's tour", () => {
  it('reads its steps in order', () => {
    expect(tourSteps('wait:2; press:find ;shot:find-bar;;home')).toEqual([
      { what: 'wait', value: '2' },
      { what: 'press', value: 'find' },
      { what: 'shot', value: 'find-bar' },
      { what: 'home', value: '' },
    ]);
  });

  it('keeps a colon inside a value', () => {
    expect(tourSteps('press:zoom:1')).toEqual([{ what: 'press', value: 'zoom:1' }]);
  });
});
