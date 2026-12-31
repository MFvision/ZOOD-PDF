import { useLayoutEffect } from 'react';
import { defaultLook, readPreferences } from '../state/preferences';
import { getSettings, useSettings } from '../state/settings';
import type { AppSettings } from '../state/settings';

/**
 * Settings › Appearance on <html>, as data attributes that
 * `styles/appearance.css` reads. An attribute is left off when the setting is
 * the look's own (its accent, coloured icons, medium size, following the
 * system), so a look with nothing chosen over it is exactly the look.
 */
export function applyAppearance(root: HTMLElement, settings: AppSettings = getSettings()): void {
  const set = (name: string, value: string | null) => {
    if (value === null) delete root.dataset[name];
    else root.dataset[name] = value;
  };
  set('icons', settings.icons === 'plain' ? 'plain' : null);
  set('iconSize', settings.iconSize === 'medium' ? null : settings.iconSize);
  set('accent', settings.accent === 'look' ? null : settings.accent);
  set('reduceTransparency', settings.reduceTransparency === 'on' ? 'on' : null);
  set('reduceMotion', settings.reduceMotion === 'on' ? 'on' : null);
}

/**
 * The look and its light or dark side, as the main window chose them, on a
 * window of its own (Ask ZOOD's island, its bubble, its glow), with
 * Settings › Appearance over them. `night` holds the window to the look's
 * dark side whatever was chosen: for one that sits under the screen's notch
 * or draws light on the screen, where a look's day colours have no place.
 */
export function applyChosenLook(root: HTMLElement, settings: AppSettings = getSettings(), night = false): void {
  const { theme, look } = readPreferences();
  const side = night ? 'dark' : theme;
  if (side && side !== 'system') root.dataset.theme = side;
  else delete root.dataset.theme;
  const shown = look ?? defaultLook();
  if (shown !== 'glass') root.dataset.look = shown;
  else delete root.dataset.look;
  applyAppearance(root, settings);
}

/**
 * Keeps a window of its own in the look the main window chose, and follows
 * it as it changes: a choice made in Settings reaches the other windows of
 * the app as a storage event.
 */
export function useChosenLook(night = false): void {
  const settings = useSettings();
  // Before the window is drawn, so it never shows a frame in another look.
  useLayoutEffect(() => {
    const apply = () => applyChosenLook(globalThis.document.documentElement, settings, night);
    apply();
    globalThis.addEventListener('storage', apply);
    return () => globalThis.removeEventListener('storage', apply);
  }, [settings, night]);
}

/**
 * Keeps <html> in step with the settings, in the main window. Before the
 * window is drawn, not after: the accent, the icon size and the rest came a
 * frame or two late at every start, so the window opened in the look's own
 * colours and sizes and then changed (the settings proof, 2026-12-21).
 */
export function SettingsEffects() {
  const settings = useSettings();
  useLayoutEffect(() => {
    applyAppearance(globalThis.document.documentElement, settings);
  }, [settings]);
  return null;
}
