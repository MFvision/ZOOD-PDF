import { useEffect } from 'react';
import { invokeHost, isTauriHost, uiLog } from '../core/host-tauri';
import { setGlassLookPending, setTallPanelEdge } from '../shell/nativeToolbarStore';
import type { ThemeMode, UiLook } from '../state/preferences';

/** The side the window is held to: the person's choice, or null to follow the system. */
export function glassSide(theme: ThemeMode): boolean | null {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return null;
}

/**
 * Holds the macOS window to the look's light or dark side, so what the system draws in it (the
 * title, its toolbar, its glass) matches the page. Nothing anywhere else.
 */
export function useNativeGlass(theme: ThemeMode): void {
  useEffect(() => {
    if (!isTauriHost()) return;
    invokeHost('glass_native_set', { dark: glassSide(theme) }).catch((error: unknown) => {
      uiLog(`glass: side failed=${String(error)}`);
    });
  }, [theme]);
}

/**
 * Tells the macOS host whether Liquid Glass is the look, so the windows it makes from now on get
 * the system's toolbar and glass panels (or lose them). Asking for less transparency is asking
 * for no glass. A window keeps what it was made with; whether one is still the other way goes
 * to Settings.
 */
export function useGlassLook(look: UiLook, lessTransparency: boolean): void {
  useEffect(() => {
    if (!isTauriHost()) return;
    invokeHost('glass_look', { on: look === 'glass' && !lessTransparency })
      .then((pending) => setGlassLookPending(pending === true))
      .catch((error: unknown) => {
        uiLog(`glass: look failed=${String(error)}`);
      });
  }, [look, lessTransparency]);
}

/** One panel of the system's glass, in the page's points from the window's top left. */
export interface GlassPanel {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  right: boolean;
}

/** A side panel that can be glass: where it is found and what the page calls it. */
export type PanelKind = 'embed' | 'pane-start' | 'pane-end' | 'home';

const one = (element: Element | null | undefined): Element[] => (element ? [element] : []);

/** The corner of a glass panel, in points: the window's own corner, less the gap around a panel. */
export const PANEL_RADIUS = 16;

/**
 * Is this a side panel standing down the window's side? A panel that became a bottom sheet (a
 * narrow window) or that is hidden is not: glass under it would show in the wrong place.
 */
export function standsAsPanel(
  rect: { width: number; height: number },
  windowWidth: number,
  windowHeight: number,
): boolean {
  return rect.width >= 120 && rect.height >= windowHeight * 0.5 && rect.width <= windowWidth * 0.6;
}

/** The panel of glass under an element: its own box, held to the right edge when it stands there. */
export function panelFor(
  rect: { x: number; y: number; width: number; height: number },
  windowWidth: number,
): GlassPanel {
  const round = (n: number) => Math.round(n * 2) / 2;
  return {
    x: round(rect.x),
    y: round(rect.y),
    width: round(rect.width),
    height: round(rect.height),
    radius: PANEL_RADIUS,
    right: rect.x + rect.width / 2 > windowWidth / 2,
  };
}

/** `rgb(…)` or `color(srgb …)` as the browser reports a colour, to sRGB 0–1; null for anything else. */
export function srgb(colour: string): [number, number, number] | null {
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(colour);
  if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255];
  const wide = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(colour);
  if (wide) return [Number(wide[1]), Number(wide[2]), Number(wide[3])];
  return null;
}

const KINDS: { kind: PanelKind; find: () => Element[] }[] = [
  {
    kind: 'embed',
    // EmbedPDF's own side bars (the pages at the start, Find at the end), inside its shadow root.
    find: () => [
      ...(globalThis.document
        .querySelector('.embed-host:not([hidden]) embedpdf-container')
        ?.shadowRoot?.querySelectorAll('#document-content > :not(.flex-1)') ?? []),
    ],
  },
  {
    kind: 'pane-start',
    find: () => one(globalThis.document.querySelector('.shell-body > .pane-start')),
  },
  {
    kind: 'pane-end',
    find: () => one(globalThis.document.querySelector('.shell-body > .pane-end')),
  },
  {
    kind: 'home',
    find: () => one(globalThis.document.querySelector('.shell[data-view="home"] .home-sidebar')),
  },
];

/**
 * The colour the host paints around the panels and along the toolbar's strip where the page paints
 * nothing: the ground the document lies on, so the strip and both sides of the document are one
 * colour (the window's own colour made a lighter column beside the tools pane); Home's own on Home.
 */
function ground(): [number, number, number] | null {
  const probe = globalThis.document.createElement('div');
  probe.style.cssText =
    'position:fixed;inline-size:0;block-size:0;background:var(--glass-ground, var(--under-page-background))';
  globalThis.document.body.append(probe);
  const colour = srgb(getComputedStyle(probe).backgroundColor);
  probe.remove();
  return colour;
}

/**
 * The side panels as Apple's own glass (macOS 26 and later, with the system toolbar on): each
 * frame the page looks where its side panels stand and, when that changed, tells the host, which
 * lays a rounded panel of the system's glass under each (`glass_panels`, src/glass.rs). A panel
 * is marked `data-glass` (`tall` when it runs the window's whole height, else `on`) and <html data-glass-panels="…"> names the kinds present, so
 * nativeGlass.css stops painting a ground exactly where the glass is. If the host says no, or
 * fails, every mark is taken away and the panels are as solid as before.
 */
export function useGlassPanels(active: boolean): void {
  useEffect(() => {
    if (!active || !isTauriHost()) return undefined;
    const root = globalThis.document.documentElement;
    let marked: Element[] = [];
    let sent = '';
    let colour: [number, number, number] | null = null;
    let frames = 0;
    let frame = 0;
    let stopped = false;

    const clear = () => {
      for (const element of marked) element.removeAttribute('data-glass');
      marked = [];
      delete root.dataset.glassPanels;
      setTallPanelEdge(null);
    };

    const look = () => {
      if (stopped) return;
      frame = requestAnimationFrame(look);
      const width = globalThis.innerWidth;
      const height = globalThis.innerHeight;
      const found: { kind: PanelKind; element: Element; panel: GlassPanel; tall: boolean }[] = [];
      for (const { kind, find } of KINDS) {
        for (const element of find()) {
          const rect = element.getBoundingClientRect();
          if (!standsAsPanel(rect, width, height)) continue;
          const panel = panelFor(rect, width);
          // On the window's left, with the document running up under the toolbar, the panel runs
          // the whole height with the window's buttons in it, as a Finder side bar does.
          const tall =
            kind !== 'pane-end' &&
            !panel.right &&
            getComputedStyle(element).getPropertyValue('--under-toolbar').trim() !== '';
          found.push({ kind, element, panel, tall });
        }
      }
      for (const element of marked)
        if (!found.some((f) => f.element === element)) element.removeAttribute('data-glass');
      marked = found.map((f) => f.element);
      for (const { element, tall } of found) {
        const mark = tall ? 'tall' : 'on';
        if (element.getAttribute('data-glass') !== mark) element.setAttribute('data-glass', mark);
      }
      const leading = found.find((f) => f.tall);
      setTallPanelEdge(leading ? Math.round(leading.panel.x + leading.panel.width) : null);
      const kinds = [...new Set(found.map((f) => f.kind))].join(' ');
      if (kinds) root.dataset.glassPanels = kinds;
      else delete root.dataset.glassPanels;

      const panels = found.map((f) => f.panel);
      // The colour is looked up now and then, not every frame: a theme or a view may have changed it.
      if (frames % 30 === 0 || colour === null) colour = ground();
      frames += 1;
      const next = JSON.stringify([panels, colour]);
      if (next === sent) return;
      sent = next;
      invokeHost('glass_panels', { panels, ground: colour })
        .then((has) => {
          if (has === true) return;
          stopped = true;
          clear();
        })
        .catch((error: unknown) => {
          uiLog(`glass: panels failed=${String(error)}`);
          stopped = true;
          clear();
        });
    };
    frame = requestAnimationFrame(look);

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clear();
      invokeHost('glass_panels', { panels: [], ground: null }).catch(() => undefined);
    };
  }, [active]);
}
