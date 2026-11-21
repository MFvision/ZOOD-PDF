import { describe, expect, it } from 'vitest';
import { glassSide, panelFor, srgb, standsAsPanel } from './nativeGlass';

describe('the system glass', () => {
  it('follows the system unless a side was chosen', () => {
    expect(glassSide('system')).toBeNull();
    expect(glassSide('dark')).toBe(true);
    expect(glassSide('light')).toBe(false);
  });

  it('is laid only under a panel standing down the side', () => {
    expect(standsAsPanel({ width: 250, height: 740 }, 1280, 800)).toBe(true);
    // A bottom sheet in a narrow window, a hidden pane, a pane over most of the window.
    expect(standsAsPanel({ width: 700, height: 300 }, 760, 800)).toBe(false);
    expect(standsAsPanel({ width: 0, height: 0 }, 1280, 800)).toBe(false);
    expect(standsAsPanel({ width: 700, height: 740 }, 760, 800)).toBe(false);
  });

  it('keeps a panel on the right to the right edge', () => {
    expect(panelFor({ x: 8, y: 52, width: 250, height: 740 }, 1280).right).toBe(false);
    expect(panelFor({ x: 992.25, y: 52, width: 280, height: 740 }, 1280)).toEqual({ x: 992.5, y: 52, width: 280, height: 740, radius: 16, right: true });
  });

  it('reads the colour the browser reports', () => {
    expect(srgb('rgb(255, 0, 51)')).toEqual([1, 0, 0.2]);
    expect(srgb('rgba(0, 0, 0, 0.5)')).toEqual([0, 0, 0]);
    expect(srgb('color(srgb 0.5 0.25 1)')).toEqual([0.5, 0.25, 1]);
    expect(srgb('transparent')).toBeNull();
  });
});
