import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../state/settings';
import { applyChosenLook } from './SettingsEffects';

/** A window's <html>, as far as the look is concerned: its data attributes. */
const windowRoot = (before: Record<string, string> = {}) => ({ dataset: { ...before } }) as unknown as HTMLElement;

/** What the main window keeps of the look and its side. */
function chosen(preferences: Record<string, unknown>) {
  const items = new Map<string, string>([['warraq.preferences', JSON.stringify(preferences)]]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => items.set(key, value), removeItem: (key: string) => items.delete(key) },
  });
}

describe('the look on a window of its own (Ask ZOOD’s island, bubble, pointer and glow)', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'localStorage');
  });

  it('puts the chosen look and its side on the window', () => {
    chosen({ look: 'garden', theme: 'dark' });
    const root = windowRoot();
    applyChosenLook(root, DEFAULT_SETTINGS);
    expect(root.dataset).toEqual({ look: 'garden', theme: 'dark' });
  });

  it('is ZOOD’s own look until one is chosen, on the system’s side', () => {
    chosen({});
    const root = windowRoot();
    applyChosenLook(root, DEFAULT_SETTINGS);
    expect(root.dataset).toEqual({ look: 'zood' });
  });

  it('takes away what an earlier choice left, as the main window does', () => {
    chosen({ look: 'glass', theme: 'system' });
    const root = windowRoot({ look: 'garden', theme: 'dark', accent: 'green' });
    applyChosenLook(root, DEFAULT_SETTINGS);
    // Liquid Glass is the look with no name, and the system's side has none either.
    expect(root.dataset).toEqual({});
  });

  it('holds a window to the look’s dark side when asked, whatever side was chosen', () => {
    for (const theme of ['light', 'system', 'dark', undefined]) {
      chosen({ look: 'lantern', theme });
      const root = windowRoot();
      applyChosenLook(root, DEFAULT_SETTINGS, true);
      expect(root.dataset).toEqual({ look: 'lantern', theme: 'dark' });
    }
  });

  it('puts Settings › Appearance over the look: a chosen accent, plain icons, less motion', () => {
    chosen({ look: 'silver', theme: 'light' });
    const root = windowRoot();
    applyChosenLook(root, { ...DEFAULT_SETTINGS, accent: 'purple', icons: 'plain', reduceMotion: 'on' });
    expect(root.dataset).toEqual({ look: 'silver', theme: 'light', accent: 'purple', icons: 'plain', reduceMotion: 'on' });
  });

  it('reads a look it does not know as none chosen', () => {
    chosen({ look: 'sunset', theme: 'sideways' });
    const root = windowRoot();
    applyChosenLook(root, DEFAULT_SETTINGS);
    expect(root.dataset).toEqual({ look: 'zood' });
  });
});
