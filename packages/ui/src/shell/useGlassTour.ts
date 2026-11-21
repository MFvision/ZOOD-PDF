import { useEffect, useRef } from 'react';
import { invokeHost, isTauriHost, uiLog } from '../core/host-tauri';
import { useI18n } from '../i18n/useT';
import { useAppDispatch } from '../state/AppContext';
import { LOOK_IDS } from '../state/preferences';
import type { UiLook } from '../state/preferences';
import { updateSettings } from '../state/settings';

/** One step of a trial's tour: its word and what follows the colon. */
export interface TourStep {
  what: string;
  value: string;
}

/** `wait:2;press:find;shot:find-bar` as steps; anything empty is left out. */
export function tourSteps(script: string): TourStep[] {
  return script
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => {
      const at = part.indexOf(':');
      return at < 0
        ? { what: part, value: '' }
        : { what: part.slice(0, at), value: part.slice(at + 1) };
    });
}

const pause = (seconds: number) =>
  new Promise<void>((done) => setTimeout(done, Math.min(Math.max(seconds, 0), 60) * 1000));

/**
 * A trial's own tour of the macOS glass (the desktop host hands the steps over only in a debug
 * run that asks for it, `glass_tour` in glass_toolbar.rs; never in an ordinary run). The page
 * walks the steps by itself (presses of the system toolbar's items by the message a click sends,
 * dark and light, Arabic and English, Home, scrolling, the window's size) and marks the log
 * where a picture is due, so the look can be checked on a Mac where nobody may press anything.
 */
export function useGlassTour(): void {
  const dispatch = useAppDispatch();
  const { setLang } = useI18n();
  const now = useRef({ dispatch, setLang });
  useEffect(() => {
    now.current = { dispatch, setLang };
  });
  useEffect(() => {
    if (!isTauriHost()) return undefined;
    let stopped = false;
    const run = async (script: string) => {
      for (const { what, value } of tourSteps(script)) {
        if (stopped) return;
        if (what === 'wait') await pause(Number(value) || 1);
        else if (what === 'press') {
          const found = await invokeHost('glass_tour_press', { id: value }).catch(() => false);
          uiLog(`tour: press ${value} found=${String(found)}`);
          await pause(1.2);
        } else if (what === 'shot') {
          await pause(1.2);
          await invokeHost('glass_tour_mark', { name: value }).catch(() => undefined);
          await pause(2.5);
        } else if (
          what === 'theme' &&
          (value === 'dark' || value === 'light' || value === 'system')
        )
          now.current.dispatch({ type: 'SET_THEME', theme: value });
        else if (what === 'lang' && (value === 'ar' || value === 'en')) now.current.setLang(value);
        else if (what === 'look' && (LOOK_IDS as readonly string[]).includes(value))
          now.current.dispatch({ type: 'SET_LOOK', look: value as UiLook });
        else if (what === 'transparency')
          updateSettings({ reduceTransparency: value === 'less' ? 'on' : 'system' });
        else if (what === 'home')
          now.current.dispatch({ type: 'SHOW_HOME', shown: value !== 'off' });
        else if (what === 'scroll') {
          const scroller = globalThis.document
            .querySelector('.embed-host embedpdf-container')
            ?.shadowRoot?.querySelector('.bg-bg-app');
          if (scroller) scroller.scrollTop = Number(value) || 0;
        } else if (what === 'size') {
          const [width, height] = value.split('x').map(Number);
          await invokeHost('glass_tour_size', { width, height }).catch(() => undefined);
        }
      }
      await invokeHost('glass_tour_mark', { name: 'done' }).catch(() => undefined);
    };
    invokeHost('glass_tour')
      .then((script) => {
        if (typeof script === 'string' && script !== '' && !stopped) void run(script);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, []);
}
