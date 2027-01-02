import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SMALL_PAGE_GLOBAL } from '../../vite/embedPatches';
import { leftOut, setWords, wordsOf } from './smallPageWords';
import type { SmallMark } from './smallPageWords';
import { keepSmallPages, SMALL_PAGE_HOOK } from './smallPages';

const half = () => (text: string) => text.length / 2;
const box = (width: number, height: number) => ({ origin: { x: 0, y: 0 }, size: { width, height } });
const answer = (value: string, more: Partial<SmallMark> = {}): SmallMark => ({
  id: value,
  type: 20,
  rect: box(100, 20),
  fontFamily: 4,
  fontSize: 10,
  appearanceModes: 1,
  field: { type: 6, value, flag: 0 },
  ...more,
});
const none = () => false;
const all = () => true;

describe('what the picture of a small page is without', () => {
  it('is an answer with no picture of its own, and not one that has it', () => {
    expect(leftOut([answer('Riyadh'), answer('Jeddah', { appearanceModes: 0 })], none).map(wordsOf)).toEqual(['Jeddah']);
  });

  it('is what was written here in letters PDFium has no face for', () => {
    const marks = [answer('Khalid'), answer('خالد'), answer('Saleh', { fontFamily: -1 })];
    expect(leftOut(marks, all).map(wordsOf)).toEqual(['خالد', 'Saleh']);
    expect(leftOut(marks.slice(0, 1), all)).toEqual([]);
  });

  // A form's own font, cut down to the letters it came with, makes an empty picture of a name.
  it('is every answer in Arabic, as on the page, and a comment that came with its picture is not', () => {
    const comment: SmallMark = { ...answer(''), id: 'note', type: 3, field: undefined, contents: 'ملاحظة' };
    expect(leftOut([answer('خالد'), answer('Saleh', { fontFamily: -1 }), comment], none).map(wordsOf)).toEqual(['خالد']);
    expect(leftOut([comment], all).map(wordsOf)).toEqual(['ملاحظة']);
  });

  it('is never what the page does not show', () => {
    expect(leftOut([answer('a', { appearanceModes: 0, flags: ['hidden'] }), answer('b', { appearanceModes: 0, flags: ['noView'] }), answer('', { appearanceModes: 0 })], all)).toEqual([]);
  });

  it('hides a password', () => {
    expect(wordsOf(answer('secret', { field: { type: 6, value: 'secret', flag: 1 << 13 } }))).toBe('******');
  });

  it('is set where the form sets it', () => {
    const x = (mark: SmallMark) => setWords(mark, half).lines[0]!.x;
    expect(x(answer('abcd'))).toBe(2);
    expect(x(answer('abcd', { textAlign: 1 }))).toBe(40);
    expect(x(answer('abcd', { textAlign: 2 }))).toBe(78);
    expect(x(answer('محمد'))).toBe(78);
  });
});

describe('the small pages', () => {
  afterEach(() => vi.useRealTimers());

  it('are asked through the global the viewer is patched with', () => {
    expect(SMALL_PAGE_HOOK).toBe(SMALL_PAGE_GLOBAL);
  });

  it('draw a page again once its change has come to rest', () => {
    vi.useFakeTimers();
    const refreshPages = vi.fn();
    const registry = { getPlugin: (id: string) => (id === 'thumbnail' ? { provides: () => ({ refreshPages }) } : null) } as unknown as PluginRegistry;
    const keeper = keepSmallPages(registry);
    keeper.changed('a', [0]);
    vi.advanceTimersByTime(200);
    keeper.changed('a', [2]);
    vi.advanceTimersByTime(200);
    expect(refreshPages).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(refreshPages.mock.calls).toEqual([['a', [0, 2]]]);
    keeper.changed('a', [1]);
    keeper.stop();
    vi.advanceTimersByTime(1000);
    expect(refreshPages).toHaveBeenCalledTimes(1);
    expect((globalThis as Record<string, unknown>)[SMALL_PAGE_HOOK]).toBeUndefined();
  });
});
