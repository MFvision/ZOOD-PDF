import { useEffect } from 'react';
import { invokeHost, isTauriHost, uiLog } from '../core/host-tauri';
import type { ThemeMode, UiLook } from '../state/preferences';
import { useSettings } from '../state/settings';

/**
 * Whether the Liquid Glass look should ask the system for its own glass: only in that look,
 * and not when the person asked for less transparency.
 */
export function wantsNativeGlass(look: UiLook, reduceTransparency: boolean): boolean {
  return look === 'glass' && !reduceTransparency;
}

/** The side the glass is held to: the person's choice, or null to follow the system. */
export function glassSide(theme: ThemeMode): boolean | null {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return null;
}

/**
 * Asks the desktop host for the system's Liquid Glass behind this window (macOS 26 and later)
 * and marks <html data-native-glass="on"> only when the host says the window has it, so
 * nativeGlass.css never clears a bar with nothing behind it. Everywhere else (a browser,
 * Windows, an older macOS) the answer is no and the look is as it was.
 */
export function useNativeGlass(look: UiLook, theme: ThemeMode): void {
  const settings = useSettings();
  const less = settings.reduceTransparency === 'on';
  useEffect(() => {
    if (!isTauriHost()) return undefined;
    const root = globalThis.document.documentElement;
    const on = wantsNativeGlass(look, less);
    let stale = false;
    invokeHost('glass_native_set', { on, dark: glassSide(theme) })
      .then((has) => {
        uiLog(`glass: look=${look} asked=${String(on)} host=${String(has)}`);
        if (stale) return;
        if (has === true) root.dataset.nativeGlass = 'on';
        else delete root.dataset.nativeGlass;
      })
      .catch((error: unknown) => {
        uiLog(`glass: look=${look} asked=${String(on)} failed=${String(error)}`);
        if (!stale) delete root.dataset.nativeGlass;
      });
    return () => {
      stale = true;
    };
  }, [look, theme, less]);
}

/**
 * The system's own toolbar (a trial, behind the host's WARRAQ_GLASS_TOOLBAR): asks the host
 * once and marks <html data-native-toolbar="on"> when the window has it, so the page's own
 * strip steps aside and the document runs under Apple's glass buttons.
 */
export function useNativeToolbar(): void {
  useEffect(() => {
    if (!isTauriHost()) return;
    const root = globalThis.document.documentElement;
    invokeHost('glass_toolbar_set')
      .then((has) => {
        uiLog(`glass: toolbar host=${String(has)}`);
        if (has === true) root.dataset.nativeToolbar = 'on';
      })
      .catch((error: unknown) => uiLog(`glass: toolbar failed=${String(error)}`));
  }, []);
}
