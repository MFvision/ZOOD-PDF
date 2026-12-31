import { describe, expect, it } from 'vitest';
import { writes } from './textView';

/**
 * Which keys start a text where the page was clicked last (`EmbedTextLayer.tsx`).
 * One too few and the first letter of a name is lost; one too many and a
 * command, or the Enter that means "done", opens an empty box.
 */
describe('a key that writes something', () => {
  const key = (key: string, more: Partial<KeyboardEvent> & { altGr?: boolean } = {}) =>
    ({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...more, getModifierState: (name: string) => name === 'AltGraph' && more.altGr === true }) as KeyboardEvent;

  it('is a letter of any keyboard, a digit, a mark or a space', () => {
    for (const one of ['a', 'R', 'س', 'لا'[0]!, '5', '٥', '-', ' ', 'é']) expect(writes(key(one))).toBe(true);
    // The first half of an é, and an @ on a German keyboard, where the key says that Ctrl and Alt are down.
    expect(writes(key('Dead'))).toBe(true);
    expect(writes(key('@', { ctrlKey: true, altKey: true, altGr: true }))).toBe(true);
  });

  it('is what was copied, on every keyboard', () => {
    expect(writes(key('v', { ctrlKey: true }))).toBe(true);
    expect(writes(key('v', { metaKey: true }))).toBe(true);
    expect(writes(key('ر', { ctrlKey: true, code: 'KeyV' }))).toBe(true);
  });

  it('is no command, and none of the keys that do something else', () => {
    for (const one of ['Enter', 'Escape', 'Tab', 'Delete', 'Backspace', 'ArrowLeft', 'Shift', 'Control', 'F5', 'Home']) expect(writes(key(one))).toBe(false);
    expect(writes(key('s', { ctrlKey: true }))).toBe(false);
    expect(writes(key('z', { metaKey: true }))).toBe(false);
    expect(writes(key('f', { altKey: true }))).toBe(false);
    expect(writes(key('v', { ctrlKey: true, altKey: true }))).toBe(false);
    expect(writes(key('ي', { isComposing: true }))).toBe(false);
  });
});
