import { describe, expect, it } from 'vitest';
import { glassSide, wantsNativeGlass } from './nativeGlass';

describe('the system glass', () => {
  it('is asked for only in the Liquid Glass look', () => {
    expect(wantsNativeGlass('glass', false)).toBe(true);
    expect(wantsNativeGlass('zood', false)).toBe(false);
    expect(wantsNativeGlass('workbench', false)).toBe(false);
  });

  it('is not asked for when the person wants less transparency', () => {
    expect(wantsNativeGlass('glass', true)).toBe(false);
  });

  it('follows the system unless a side was chosen', () => {
    expect(glassSide('system')).toBeNull();
    expect(glassSide('dark')).toBe(true);
    expect(glassSide('light')).toBe(false);
  });
});
