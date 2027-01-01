import { useEffect, useRef } from 'react';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { SHEET_QUERY } from './sheetDrag';
import { comboOf, normalizeKeys, shortcutLetter } from './shortcutEcho';
import { isApplePlatform, useMenuModel } from './menuModel';
import type { MenuItemModel } from './menuModel';
import { isCovered, isEditable } from './typing';
import { openSupportAt } from '../support/open';
import { warraqOwnsDocument } from '../state/appReducer';
import { selectAllIn } from '../embed/selectAll';
import { linkJumpsIn } from '../embed/linkJumps';
import { deleteSelectedMarks, embedLayerOpen, formToolInHand, putToolAway } from '../embed/markKeys';
import { remoteView } from '../remote/store';
import { commandActive, EMBED_COMMANDS, embedSearchField, reachEmbedSearch, runCommand, searchState, searchStep } from '../embed/embedControl';

const isZoomInKey = (event: KeyboardEvent) =>
  event.key === '=' || event.key === '+' || event.code === 'Equal' || event.code === 'NumpadAdd';
const isZoomOutKey = (event: KeyboardEvent) =>
  event.key === '-' || event.code === 'Minus' || event.code === 'NumpadSubtract';

/**
 * Global shortcuts documented in SHORTCUTS.md. Ctrl and Cmd are interchangeable.
 *
 * They act on the view on screen (`viewCommand`). EmbedPDF also listens for
 * most of these while it is showing and takes the key first, so each runs
 * once; the ones it has no key for — F4, Mod+Shift+N — arrive here and are
 * handed to it.
 *
 * The paragraph editor stops Escape and Mod+Enter before they reach here, and
 * undo/redo are no-ops on an empty stack, so typing inside it is unaffected.
 */
export function useKeyboardShortcuts(): void {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const services = useServices();
  const stateRef = useRef(state);
  const servicesRef = useRef(services);
  // The commands whose keys the person changed (Settings › Keyboard), read at the key press.
  const menus = useMenuModel();
  const reboundRef = useRef<MenuItemModel[]>([]);
  // Something for Escape to close was open as the key went down. Asked before
  // anything has closed: EmbedPDF's own menus close and let the key pass on.
  const layerOpenRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
    servicesRef.current = services;
  }, [state, services]);

  useEffect(() => {
    reboundRef.current = menus.flatMap((menu) => menu.items).filter((item) => item.defaultKeys !== undefined && item.keys !== item.defaultKeys);
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A changed shortcut first: its new keys run its command, and its old
      // keys do nothing, so they are free for another.
      if (reboundRef.current.length > 0 && !['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) {
        const combo = normalizeKeys(comboOf(event, isApplePlatform()));
        const chosen = reboundRef.current.find((item) => item.keys && normalizeKeys(item.keys) === combo);
        if (chosen) {
          event.preventDefault();
          if (!chosen.disabled) chosen.onSelect?.();
          return;
        }
        if (reboundRef.current.some((item) => item.defaultKeys && normalizeKeys(item.defaultKeys) === combo)) {
          event.preventDefault();
          return;
        }
      }
      const current = stateRef.current;
      const hasDocument = current.view === 'viewer' && current.document !== null;
      const mod = event.metaKey || event.ctrlKey;

      // Help & Support: F1, and on a Mac also ⌘? (the Mac's own help key).
      const macHelp = event.key === '?' && event.metaKey && !event.ctrlKey && !event.altKey && isApplePlatform();
      if ((event.key === 'F1' && !mod && !event.altKey && !event.shiftKey) || macHelp) {
        event.preventDefault();
        openSupportAt('ask', () => dispatch({ type: 'DIALOG', dialog: 'support' }));
        return;
      }
      if (event.key === 'F4' && !mod && !event.altKey) {
        event.preventDefault();
        // A narrow window raises the sheet for a chosen tool only (panes.css).
        const noSheet = globalThis.matchMedia?.(SHEET_QUERY).matches && current.rightPane.activeTool === null;
        if (event.shiftKey) {
          if (!noSheet) dispatch({ type: 'TOGGLE_RIGHT_PANE' });
        }
        else if (hasDocument) services.viewCommand('sidebar');
        return;
      }
      // Delete and Backspace remove the mark selected on the page, as its bin
      // button does (embed/markKeys.ts). While words are typed they are the
      // typing's, and nothing goes from behind a dialog, the slides or one of
      // EmbedPDF's own windows: Delete with its Print window open took away
      // the mark that was selected behind it (2026-12-31).
      if ((event.key === 'Delete' || event.key === 'Backspace') && !mod && !event.altKey && !event.shiftKey) {
        const target = event.composedPath()[0] as Element | undefined;
        const registry = services.embedRegistry;
        if (!hasDocument || !registry || event.defaultPrevented || !services.embedShowing || warraqOwnsDocument(current)) return;
        if (isEditable(target) || target?.closest?.('select') || isCovered() || embedLayerOpen(registry)) return;
        if (deleteSelectedMarks(registry)) event.preventDefault();
        return;
      }
      // Escape puts the drawing tool away, once nothing is open for it to
      // close. In a text box on the page the words typed so far stay: leaving
      // the box keeps them, as a click beside it does.
      if (event.key === 'Escape' && !mod && !event.altKey && !event.shiftKey) {
        const target = event.composedPath()[0] as HTMLElement | undefined;
        const registry = services.embedRegistry;
        if (!hasDocument || !registry || event.defaultPrevented || layerOpenRef.current || !services.embedShowing || warraqOwnsDocument(current)) return;
        const inView = target?.getRootNode() instanceof ShadowRoot;
        const onPage = target?.isContentEditable === true && inView;
        if (isEditable(target) && !onPage) {
          // The boxes of a field's properties, open beside the page while the
          // tool that made it is still in the hand: left first, which keeps
          // what was typed (row J25, 2026-12-31). Any other box is its own.
          if (!inView || !formToolInHand(registry)) return;
          target?.blur();
        }
        if (!putToolAway(registry)) return;
        event.preventDefault();
        if (onPage) target.blur();
        return;
      }
      if (!mod || event.altKey) return;
      // The letter wherever the layout puts it: on an Arabic keyboard ⌘Z types ئ.
      const key = shortcutLetter(event);

      // In a text field Undo and Redo are the typing's. Handled here, not left
      // to the browser, so the macOS menu bar's Undo never runs on top of it.
      // Ctrl+Y redoes too, as in every Windows program: it did so only while
      // EmbedPDF's view had the keyboard, and did nothing in Edit or Organize.
      const redoes = key === 'y' && event.ctrlKey && !event.shiftKey && !isApplePlatform();
      if ((key === 'z' || redoes) && isEditable(event.composedPath()[0] as Element)) {
        event.preventDefault();
        document.execCommand(event.shiftKey || redoes ? 'redo' : 'undo');
        return;
      }
      if (redoes) {
        event.preventDefault();
        if (hasDocument) services.viewCommand('redo');
        return;
      }

      if (event.shiftKey) {
        if (key === 'n' && hasDocument) {
          event.preventDefault();
          dispatch({ type: 'DIALOG', dialog: 'goto' });
        } else if (key === 'z' && hasDocument) {
          event.preventDefault();
          services.viewCommand('redo');
        } else if (isZoomInKey(event) && hasDocument) {
          event.preventDefault();
          services.viewCommand('zoom-in');
        }
        return;
      }
      if (key === ',' || event.code === 'Comma') {
        event.preventDefault();
        dispatch({ type: 'DIALOG', dialog: 'settings' });
      } else if (key === 'o') {
        event.preventDefault();
        services.requestOpenFile();
      } else if (key === 's') {
        // Always swallowed, so the browser's own "save page" never appears.
        event.preventDefault();
        if (hasDocument) void services.saveDocument();
      } else if (key === 'z' && hasDocument) {
        event.preventDefault();
        services.viewCommand('undo');
      } else if (key === 'f' && hasDocument) {
        event.preventDefault();
        services.viewCommand('find');
      } else if (isZoomInKey(event) && hasDocument) {
        event.preventDefault();
        services.viewCommand('zoom-in');
      } else if (isZoomOutKey(event) && hasDocument) {
        event.preventDefault();
        services.viewCommand('zoom-out');
      } else if ((key === '0' || event.code === 'Numpad0') && hasDocument) {
        event.preventDefault();
        services.viewCommand('fit-page');
      } else if ((key === '1' || event.code === 'Numpad1') && hasDocument) {
        // Fit width, as EmbedPDF has it: one meaning for the key in both views.
        event.preventDefault();
        services.viewCommand('fit-width');
      } else if (key === 'p' && hasDocument) {
        // Never the browser's print of the whole window.
        event.preventDefault();
        if (services.canPrint) services.viewCommand('print');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dispatch, services]);

  // Before EmbedPDF sees them (the capture phase): the keys a reader who
  // uses only the keyboard reached for and found dead (First Five, Abu Fahad,
  // 2026-10-31). Each one taken here stops there, so it never runs twice.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Keys the person gave to another command (Settings › Keyboard), or took
      // away from one, are the other handler's to run or to swallow.
      if (reboundRef.current.length > 0 && !['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) {
        const combo = normalizeKeys(comboOf(event, isApplePlatform()));
        const rebound = (keys?: string) => keys !== undefined && normalizeKeys(keys) === combo;
        if (reboundRef.current.some((item) => rebound(item.keys) || rebound(item.defaultKeys))) return;
      }
      const current = stateRef.current;
      const hasDocument = current.view === 'viewer' && current.document !== null;
      const registry = services.embedRegistry;
      const mod = event.metaKey || event.ctrlKey;
      const take = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if (event.key === 'Escape') {
        layerOpenRef.current =
          document.querySelector('dialog[open], .popover:not([data-leaving]), [role="menu"], .guide-layer') !== null ||
          remoteView().presenting ||
          (registry ? embedLayerOpen(registry) : false);
      }
      const inSearch = (event.composedPath()[0] as Element | undefined) === embedSearchField();
      // F10, as in every Windows program: the keyboard to the menu bar.
      if (event.key === 'F10' && !mod && !event.altKey && !event.shiftKey) {
        const first = document.querySelector<HTMLElement>('.menubar [role="menuitem"]');
        if (first) {
          take();
          first.focus();
        }
        return;
      }
      // Ctrl+F: the search field, ready to type in; pressed again, it stays
      // open. Just after a file opens there is no viewer to ask yet: the
      // search is opened once there is, and what is typed waits for it.
      if (hasDocument && mod && !event.altKey && !event.shiftKey && shortcutLetter(event) === 'f' && !warraqOwnsDocument(current)) {
        take();
        const searched = current.document?.id;
        reachEmbedSearch(() => {
          const now = stateRef.current;
          if (now.view !== 'viewer' || now.document?.id !== searched || warraqOwnsDocument(now)) return null;
          // A window over the pages has the keyboard: nothing typed into it is kept from it.
          if (document.querySelector('dialog[open], [aria-modal="true"]')) return null;
          const viewer = servicesRef.current.embedRegistry;
          if (!viewer) return false;
          if (!commandActive(viewer, EMBED_COMMANDS.find)) runCommand(viewer, EMBED_COMMANDS.find);
          return commandActive(viewer, EMBED_COMMANDS.find);
        });
        return;
      }
      if (!hasDocument || !registry) return;
      const searching = commandActive(registry, EMBED_COMMANDS.find);
      // Esc in the search field closes the search, as in every reader, and
      // the pages have the keyboard again. EmbedPDF's panel has no key for
      // it: "Esc: close bar or dialog" in the list of shortcuts did nothing
      // there (found 2026-12-21).
      if (event.key === 'Escape' && !mod && !event.altKey && !event.shiftKey && inSearch && searching) {
        take();
        runCommand(registry, EMBED_COMMANDS.find);
        return;
      }
      // F3 and Shift+F3, and Enter again in the field once it has searched: the next or previous place.
      const again = inSearch && event.key === 'Enter' && !mod && !event.altKey;
      if ((event.key === 'F3' && !mod && !event.altKey) || again) {
        const state = searchState(registry);
        const field = embedSearchField();
        const sameWords = state !== null && field !== null && field.value.trim() === state.query.trim();
        if (event.key === 'F3' || (sameWords && state!.total > 0)) {
          if (searchStep(registry, !event.shiftKey)) take();
          else if (event.key === 'F3') {
            take();
            if (!searching) runCommand(registry, EMBED_COMMANDS.find);
            reachEmbedSearch();
          }
        }
        return;
      }
      // Alt+Left and Alt+Right, as in a browser: back to where a link, a
      // bookmark or Go to page was followed from, and on again. EmbedPDF keeps
      // no such places, so a jump could not be undone (embed/linkJumps.ts).
      if (event.altKey && !mod && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        if (!services.embedShowing || isEditable(event.composedPath()[0] as Element) || document.querySelector('dialog[open]')) return;
        const jumps = linkJumpsIn(registry);
        // Taken even with nowhere to go: Alt+Left must never leave the app for the browser's last page.
        take();
        if (event.key === 'ArrowLeft') jumps.back();
        else jumps.forward();
        return;
      }
      if (!mod || event.altKey) return;
      const key = shortcutLetter(event);
      // Ctrl+A: every page's text, to copy (sweep 2026-12-21, D7) — EmbedPDF
      // has no key for it, the browser took it, and nothing on the pages was
      // selected (embed/selectAll.ts). 0.4.45 selected the page on screen;
      // this is the whole file, as every reader does. A text field keeps its
      // own, and so do a dialog, Organize's page grid and Warraq's editor.
      if (key === 'a' && !event.shiftKey) {
        const target = event.composedPath()[0] as Element | undefined;
        if (isEditable(target) || target?.closest?.('[role="dialog"]') || document.querySelector('dialog[open]') || warraqOwnsDocument(current)) return;
        if (!services.embedShowing) return;
        take();
        void selectAllIn(registry).selectAll();
        return;
      }
      if (key === 'g') {
        // ⌘G and ⇧⌘G on a Mac: the next and previous match, as in every Mac app.
        if (isApplePlatform()) {
          if (event.metaKey && !event.ctrlKey && searchStep(registry, !event.shiftKey)) take();
          return;
        }
        // Ctrl+G elsewhere: Go to page, as in Word; Ctrl+Shift+N still works too.
        if (!event.shiftKey && event.ctrlKey) {
          take();
          dispatch({ type: 'DIALOG', dialog: 'goto' });
        }
        return;
      }
      // Ctrl+W or Ctrl+F4 closes the document, not the program (Alt+F4 stays
      // the window's). On a Mac ⌘W is the menu bar's Close Window.
      if ((key === 'w' && !event.shiftKey && !isApplePlatform()) || (event.key === 'F4' && event.ctrlKey && !event.metaKey)) {
        take();
        services.closeDocument();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dispatch, services]);
}
