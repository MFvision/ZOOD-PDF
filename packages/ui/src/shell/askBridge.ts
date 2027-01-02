import { useEffect, useRef } from 'react';
import { invokeHost, isTauriHost, onHostEvent } from '../core/host-tauri';
import { onlyLogged } from '../core/failures';
import { useI18n } from '../i18n/useT';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import type { BookEntry, BookStep } from '../ask/book';
import { configurePresence } from '../ask/presence';
import { applySetting, settingEntry, settingNow } from '../ask/settingsBook';
import type { SettingSetters } from '../ask/settingsBook';
import { openSettingsAt } from '../settings/SettingsWindow';
import type { SectionId } from '../settings/SettingsWindow';
import type { MenuModel } from './menuModel';
import './askSpot.css';

/**
 * The editor window's side of Ask ZOOD's command book (`ask/book.ts`): it
 * hands the island the list of what can be done here — every menu item,
 * enabled as the menu shows it, and Home — and runs a step it is sent, the
 * same way choosing it in the menu would. No picture is taken and no mouse
 * is moved.
 *
 * Do it for me: the step's button, when it is on the screen, is lit for a
 * moment first, so the person sees what is being done. Show me: the button
 * is lit with what to do, and the step is done when the person clicks it;
 * a command inside a closed menu lights that menu first. On a Mac, where the
 * menus are the system's, a step with no button of its own says where it is.
 *
 * A setting (`ask/settingsBook.ts`) is run in Settings itself: the window
 * opens at its page, its row is lit, and it is changed — or, for Show me,
 * the row stays lit until the person changes it.
 */

export const BOOK_EVENT = 'ask://book';
/** How big the open document is (`ask/fileSize.ts`). */
export const DOCUMENT_EVENT = 'ask://document';
export const COMMAND_EVENT = 'ask://command';
export const COMMAND_STOP_EVENT = 'ask://command-stop';

interface CommandRequest {
  request: number;
  step: BookStep;
  mode: 'do' | 'show';
}

/** What the island is told after a step. */
export interface CommandDone {
  ran: boolean;
  /**
   * Why not: `missing` (no such command now), `disabled`, `stopped`, `hidden` (Show me found no button), `failed` (tried,
   * and it did not work or was cancelled), `going` (still at work, or waiting for the person in its own window).
   */
  reason?: string;
  /** Show me: the menu the person was pointed to first, by its name. */
  menu?: string;
  /** A setting: what it was before the step, as `settingsBook.ts` names values. */
  before?: string | null;
}

/** How long Do it for me lights a button before running it. */
const LIT_MS = 650;
/** How long a command may work before the island is told that it is still going: the host waits 10 s for the answer (`ask/book.rs`). */
const WORKS_MS = 8000;
/** How long Show me waits for the person's click. */
const SHOW_WAITS_MS = 5 * 60_000;

function visible(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
}

/** The button of a command on the screen now, if it has one. */
export function buttonOf(id: string, label: string): HTMLElement | null {
  const tagged = Array.from(document.querySelectorAll(`[data-command="${CSS.escape(id)}"]`)).find(visible);
  if (tagged) return tagged;
  const name = label.replace(/…/g, '').trim();
  if (!name) return null;
  const named = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], [role="menuitem"], [role="tab"], a')).find(
    (element) =>
      visible(element) &&
      (element.getAttribute('aria-label') === name ||
        element.getAttribute('title') === name ||
        element.textContent?.replace(/…/g, '').trim() === name),
  );
  return named ?? null;
}

let spot: HTMLDivElement | null = null;
/** The frame in which a lit element is next looked for. */
let following = 0;

/**
 * Where a light goes: in an open dialog, which sits above the page (the
 * top layer), or on the page; and how far the dialog moves what is fixed in
 * it, when it makes its own frame (a transform, a filter): by where it is,
 * less how far its own content is scrolled.
 */
function layerOf(element: HTMLElement): { host: HTMLElement; shift: () => { dx: number; dy: number } } {
  const dialog = element.closest<HTMLElement>('dialog[open]');
  if (!dialog) return { host: document.body, shift: () => ({ dx: 0, dy: 0 }) };
  const style = getComputedStyle(dialog);
  const framed = style.transform !== 'none' || style.filter !== 'none' || (style.backdropFilter ?? 'none') !== 'none';
  return {
    host: dialog,
    shift: () => {
      if (!framed) return { dx: 0, dy: 0 };
      const box = dialog.getBoundingClientRect();
      return { dx: box.left - dialog.scrollLeft, dy: box.top - dialog.scrollTop };
    },
  };
}

/**
 * Lights `element` with `words` beside it. The light stays on its element
 * while it is lit: a page still settling under it (a scroll, a part above
 * it that arrives a moment later) left the ring where the element had been.
 */
function light(element: HTMLElement, words: string): void {
  unlight();
  const { host, shift } = layerOf(element);
  const ring = document.createElement('div');
  ring.className = 'ask-spot';
  const label = words ? document.createElement('span') : null;
  if (label) {
    label.className = 'ask-spot-label';
    label.textContent = words;
    ring.append(label);
  }
  let placed = '';
  const place = () => {
    const box = element.getBoundingClientRect();
    const { dx, dy } = shift();
    const at = `${box.left - 6 - dx},${box.top - 6 - dy},${box.width + 12},${box.height + 12}`;
    if (at === placed) return;
    placed = at;
    ring.style.left = `${box.left - 6 - dx}px`;
    ring.style.top = `${box.top - 6 - dy}px`;
    ring.style.width = `${box.width + 12}px`;
    ring.style.height = `${box.height + 12}px`;
    if (!label) return;
    if (box.top > innerHeight - 80) label.dataset.above = 'true';
    else delete label.dataset.above;
  };
  place();
  host.append(ring);
  spot = ring;
  const follow = () => {
    if (spot !== ring) return;
    place();
    following = requestAnimationFrame(follow);
  };
  following = requestAnimationFrame(follow);
}

function unlight(): void {
  cancelAnimationFrame(following);
  spot?.remove();
  spot = null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** A setting's row in the open Settings window, by its label (or its group, by the group's title). */
export function settingRow(label: string): HTMLElement | null {
  const name = label.trim();
  const titled = Array.from(document.querySelectorAll<HTMLElement>('.prefs-row-label, .prefs-group-title, .prefs-subhead')).find(
    (element) => element.textContent?.trim() === name,
  );
  if (!titled) return null;
  // A part of a page under its own heading (Ask ZOOD's History): the heading with what it says.
  if (titled.classList.contains('prefs-subhead')) return titled.closest<HTMLElement>('.prefs-part') ?? titled;
  return titled.closest<HTMLElement>('.prefs-row') ?? titled.closest<HTMLElement>('.prefs-group') ?? titled;
}

/** How long a setting changed, or only shown, stays lit. */
const SETTING_SHOWN_MS = 2600;

/** The menus as the island's book, with Home beside them. */
export function entriesOf(menus: readonly MenuModel[], homeLabel: string, home: boolean): BookEntry[] {
  const entries: BookEntry[] = menus.flatMap((menu) =>
    menu.items.map((item) => ({ id: item.id, label: item.label, menu: menu.label, enabled: !item.disabled && Boolean(item.onSelect) })),
  );
  entries.push({ id: 'home', label: homeLabel, menu: '', enabled: home });
  return entries;
}

/** Listens for the island while this editor window is up. */
export function useAskBridge(menus: readonly MenuModel[], nativeMenu: boolean): void {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const services = useServices();
  const { t, lang, setLang } = useI18n();
  // The tray menu speaks the app's language (`presence.rs`).
  useEffect(() => {
    void configurePresence({ lang });
  }, [lang]);
  // The newest menus, state and services, for the listeners made once.
  const now = useRef({ menus, state, dispatch, services, t, nativeMenu, lang, setLang });
  useEffect(() => {
    now.current = { menus, state, dispatch, services, t, nativeMenu, lang, setLang };
  });
  /** The Show me step waiting for a click: ends it. */
  const waiting = useRef<((done: CommandDone) => void) | null>(null);
  /** Counts the times a step was told to stop: one that waited meanwhile is not run. */
  const stopped = useRef(0);

  useEffect(() => {
    if (!isTauriHost()) return;
    const reply = (request: number, answer: unknown) =>
      void invokeHost('ask_relay_reply', { request, answer }).catch(() => undefined);

    const homeShown = () => {
      const { state: current } = now.current;
      return current.view === 'viewer' && current.document !== null;
    };

    const run = async (step: BookStep): Promise<CommandDone> => {
      const { menus: current, dispatch: send, services: doing, state: app } = now.current;
      if (step.id === 'home') {
        if (homeShown()) send({ type: 'SHOW_HOME', shown: true });
        return { ran: true };
      }
      if (step.id === 'goto' && step.page !== undefined) {
        const count = app.document?.pageCount ?? 0;
        if (step.page < 1 || step.page > count) return { ran: false, reason: 'page' };
        doing.goToPage(step.page);
        return { ran: true };
      }
      if (step.id === 'find' && step.query) {
        if (!app.document) return { ran: false, reason: 'disabled' };
        send({ type: 'FIND_OPEN' });
        send({ type: 'FIND_QUERY', query: step.query });
        return { ran: true };
      }
      const item = current.flatMap((menu) => menu.items).find((one) => one.id === step.id);
      if (!item?.onSelect) return { ran: false, reason: 'missing' };
      if (item.disabled) return { ran: false, reason: 'disabled' };
      // Save and the like are done when they say so: "done" was once answered with the save panel cancelled.
      const work = item.onSelect();
      if (!work) return { ran: true };
      const ended = await Promise.race([work, sleep(WORKS_MS)]);
      return ended === undefined ? { ran: false, reason: 'going' } : ended ? { ran: true } : { ran: false, reason: 'failed' };
    };

    const show = (step: BookStep): Promise<CommandDone> =>
      new Promise((resolve) => {
        const { menus: current, nativeMenu: native } = now.current;
        const words = step.label.replace(/…/g, '');
        let button = buttonOf(step.id, step.label);
        let menuName: string | undefined;
        if (!button && !native) {
          // In a closed menu: its name is lit; the item, once the menu is open.
          const menu = current.find((one) => one.items.some((item) => item.id === step.id));
          const title = menu ? document.querySelector<HTMLElement>(`[data-menu="${CSS.escape(menu.id)}"]`) : null;
          if (menu && visible(title)) {
            button = title;
            menuName = menu.label;
          }
        }
        if (!button) return resolve({ ran: false, reason: 'hidden' });
        light(button, menuName ? `${menuName} › ${words}` : words);
        let timer = 0;
        const finish = (done: CommandDone) => {
          window.clearTimeout(timer);
          document.removeEventListener('click', onClick, true);
          waiting.current = null;
          unlight();
          resolve(done);
        };
        const target = button;
        const onClick = (event: MouseEvent) => {
          if (!(event.target instanceof Node) || !target.contains(event.target)) return;
          if (!menuName) return finish({ ran: true });
          // The menu is open now: its item is lit, and its click is the step.
          window.setTimeout(() => {
            const item = buttonOf(step.id, step.label);
            if (!item) return finish({ ran: false, reason: 'hidden', menu: menuName });
            light(item, words);
            document.removeEventListener('click', onClick, true);
            const onItem = (next: MouseEvent) => {
              if (!(next.target instanceof Node) || !item.contains(next.target)) return;
              document.removeEventListener('click', onItem, true);
              finish({ ran: true });
            };
            document.addEventListener('click', onItem, true);
          }, 120);
        };
        document.addEventListener('click', onClick, true);
        timer = window.setTimeout(() => finish({ ran: false, reason: 'stopped' }), SHOW_WAITS_MS);
        waiting.current = finish;
      });

    /** Waits for the person's click inside `target`, lit with `words`. */
    const clickIn = (target: HTMLElement, words: string): Promise<CommandDone> =>
      new Promise((resolve) => {
        light(target, words);
        let timer = 0;
        const finish = (done: CommandDone) => {
          window.clearTimeout(timer);
          document.removeEventListener('click', onClick, true);
          waiting.current = null;
          unlight();
          resolve(done);
        };
        const onClick = (event: MouseEvent) => {
          if (event.target instanceof Node && target.contains(event.target)) window.setTimeout(() => finish({ ran: true }), 300);
        };
        document.addEventListener('click', onClick, true);
        timer = window.setTimeout(() => finish({ ran: false, reason: 'stopped' }), SHOW_WAITS_MS);
        waiting.current = finish;
      });

    const setting = async (step: BookStep, mode: 'do' | 'show'): Promise<CommandDone> => {
      const turn = stopped.current;
      const gone = () => stopped.current !== turn;
      const { dispatch: send, t: say, state: app, lang: language, setLang: changeLang } = now.current;
      const page = step.setting?.startsWith('page:') ? (step.setting.slice(5) as SectionId) : null;
      const entry = page ? undefined : settingEntry(step.setting ?? '');
      if (!entry && !page) return { ran: false, reason: 'missing' };
      // Settings opens at the setting's page, afresh if it was open at another.
      if (app.dialog === 'settings') {
        send({ type: 'DIALOG', dialog: null });
        await sleep(60);
      }
      if (gone()) return { ran: false, reason: 'stopped' };
      openSettingsAt(entry?.section ?? page ?? 'general', () => send({ type: 'DIALOG', dialog: 'settings' }));
      await sleep(350);
      if (gone()) return { ran: false, reason: 'stopped' };
      if (!entry) return { ran: true };
      const name = say(entry.label);
      const row = settingRow(name);
      row?.scrollIntoView({ block: 'center' });
      await sleep(row ? 120 : 0);
      const setters: SettingSetters = {
        setLang: (next) => changeLang(next),
        setTheme: (theme) => send({ type: 'SET_THEME', theme }),
        setLook: (look) => send({ type: 'SET_LOOK', look }),
        theme: app.theme,
        look: app.look,
        lang: language === 'en' ? 'en' : 'ar',
      };
      const before = await settingNow(entry, setters).catch(() => null);
      if (mode === 'show') {
        // A page of its own ("my details", "fonts"): the page is what was asked for.
        if (!row) return entry.kind === 'show' ? { ran: true, before } : { ran: false, reason: 'hidden' };
        return { ...(await clickIn(row, step.label || name)), before };
      }
      if (row) light(row, step.label || name);
      if (step.value === null || step.value === undefined) {
        await sleep(SETTING_SHOWN_MS);
        unlight();
        return { ran: true, before };
      }
      await sleep(LIT_MS);
      if (gone()) return { ran: false, reason: 'stopped', before };
      if (before === step.value) {
        await sleep(SETTING_SHOWN_MS - LIT_MS);
        unlight();
        return { ran: true, reason: 'same', before };
      }
      const changed = await applySetting(entry, step.value, setters).catch(() => false);
      await sleep(SETTING_SHOWN_MS - LIT_MS);
      unlight();
      // A setting the host keeps is read by the page when it opens: Settings opens afresh to show the change.
      if (changed && entry.host) {
        send({ type: 'DIALOG', dialog: null });
        await sleep(60);
        openSettingsAt(entry.section, () => send({ type: 'DIALOG', dialog: 'settings' }));
      }
      return changed ? { ran: true, before } : { ran: false, reason: 'disabled', before };
    };

    const stops = [
      onHostEvent<{ request: number }>(BOOK_EVENT, ({ request }) => {
        const { menus: current, t: say } = now.current;
        reply(request, { entries: entriesOf(current, say('home.title'), homeShown()) });
      }),
      onHostEvent<{ request: number }>(DOCUMENT_EVENT, ({ request }) => {
        void (async () => {
          // One still opening is waited for: it is the file that is asked about.
          for (let waited = 0; now.current.state.loadingName !== null && waited < WORKS_MS; waited += 100) await sleep(100);
          const { document: shown, loadingName } = now.current.state;
          if (loadingName !== null) return reply(request, { name: loadingName, bytes: null });
          const name = shown?.name;
          if (name === undefined) return reply(request, null);
          // As Save would write it now, with what was changed since it was opened.
          const bytes = (await now.current.services.readFile().catch(onlyLogged('reading the open document for its size')))?.byteLength ?? null;
          const same = now.current.state.document?.name === name;
          reply(request, { name, bytes: same ? bytes : null });
        })();
      }),
      onHostEvent<CommandRequest>(COMMAND_EVENT, ({ request, step, mode }) => {
        void (async () => {
          if (step.id === 'setting') return reply(request, await setting(step, mode).catch((error: unknown) => ({ ran: false, reason: String(error) })));
          if (mode === 'show') return reply(request, await show(step));
          const turn = stopped.current;
          const button = buttonOf(step.id, step.label);
          if (button) {
            light(button, step.label.replace(/…/g, ''));
            await sleep(LIT_MS);
            unlight();
            if (stopped.current !== turn) return reply(request, { ran: false, reason: 'stopped' });
          }
          let done: CommandDone;
          try {
            done = await run(step);
          } catch (error) {
            done = { ran: false, reason: String(error) };
          }
          reply(request, done);
        })();
      }),
      onHostEvent<null>(COMMAND_STOP_EVENT, () => {
        stopped.current += 1;
        waiting.current?.({ ran: false, reason: 'stopped' });
        unlight();
      }),
    ];
    return () => {
      for (const stop of stops) stop();
      unlight();
    };
  }, []);
}
