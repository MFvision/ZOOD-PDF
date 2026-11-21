import { useEffect, useRef, useState } from 'react';
import { invokeHost, isTauriHost, onHostEvent, uiLog } from '../core/host-tauri';
import { setZoom, watchZoom } from '../embed/embedControl';
import type { EmbedZoom } from '../embed/embedControl';
import { useI18n } from '../i18n/useT';
import { remoteAvailable } from '../remote/host';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { hasUnsavedEdits } from '../state/appReducer';
import { documentStem } from '../state/saveFile';
import { formatZoom, ZOOM_STEPS } from '../state/zoom';
import { findTool } from '../tools/tools';
import { useInspectorHidden, useMenuModel } from './menuModel';
import { toolbarModel } from './nativeToolbarModel';
import { setNativeToolbarOn, useTallPanelEdge } from './nativeToolbarStore';
import type { ToolbarChoice, ToolbarCommand } from './nativeToolbarModel';
import { useShareWays } from './ShareButton';

/** Emitted by `glass_toolbar.rs` when an item of the system toolbar is chosen. */
const TOOLBAR_EVENT = 'warraq://toolbar';
/** The commands the toolbar shows, by the menu bar's ids. */
const COMMANDS = [
  'left-pane',
  'zoom-in',
  'zoom-out',
  'markup',
  'edit-mode',
  'undo',
  'redo',
  'find',
  'read-aloud',
  'save',
  'present',
  'phone-remote',
  'right-pane',
] as const;

/**
 * The macOS app's own toolbar, Apple's Liquid Glass buttons over the document (a trial, on only
 * where the host says so). The page hands the host a model of its top bar on every change, as it
 * does for the menu bar, and runs what is chosen there by the same code as its own toolbar and
 * menus. With it on, <html data-native-toolbar="on"> lets the page's own strip step aside.
 */
export function useNativeToolbar(): void {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const services = useServices();
  const { t, dir } = useI18n();
  const menus = useMenuModel();
  const shareWays = useShareWays();
  const noInspector = useInspectorHidden();
  const leadingPanel = useTallPanelEdge();
  const [available, setAvailable] = useState(false);
  const [embedZoom, setEmbedZoom] = useState<EmbedZoom | null>(null);
  const actions = useRef(new Map<string, () => void>());
  const sent = useRef('');

  useEffect(() => {
    if (!isTauriHost()) return;
    invokeHost('glass_toolbar_available')
      .then((yes) => {
        uiLog(`glass: toolbar available=${String(yes)}`);
        setAvailable(yes === true);
      })
      .catch(() => setAvailable(false));
  }, []);

  const { embedRegistry } = services;
  useEffect(() => {
    if (!available || !embedRegistry) return;
    return watchZoom(embedRegistry, setEmbedZoom);
  }, [available, embedRegistry]);

  // Home over an open document is Home: no document's buttons or name there.
  const hasDocument = state.view === 'viewer' && state.document !== null && !state.homeShown;
  const organizing = hasDocument && state.rightPane.activeTool === 'organize';
  const run = new Map<string, () => void>();
  const commands: Record<string, ToolbarCommand | undefined> = {};
  const menuItems = menus.flatMap((menu) => menu.items);
  for (const id of COMMANDS) {
    const item = menuItems.find((entry) => entry.id === id);
    if (!item) continue;
    commands[id] = { label: item.label, enabled: !item.disabled, on: item.checked === true };
    if (item.onSelect) run.set(id, item.onSelect);
  }

  const fromEmbed = services.embedShowing && embedZoom !== null;
  const scale = fromEmbed ? embedZoom.scale : state.zoom;
  const mode = fromEmbed ? embedZoom.mode : state.zoomMode;
  const zoomChoices: ToolbarChoice[] = [];
  for (const id of ['fit-width', 'fit-page'] as const) {
    const item = menuItems.find((entry) => entry.id === id);
    if (!item) continue;
    zoomChoices.push({
      id: `zoom:${id}`,
      label: item.label,
      enabled: !item.disabled,
      checked: mode === id,
      separatorBefore: false,
    });
    if (item.onSelect) run.set(`zoom:${id}`, item.onSelect);
  }
  ZOOM_STEPS.forEach((step, index) => {
    const id = `zoom:${step}`;
    zoomChoices.push({
      id,
      label: formatZoom(step),
      enabled: true,
      checked: mode === 'custom' && Math.abs(step - scale) < 0.001,
      separatorBefore: index === 0,
    });
    run.set(id, () => {
      if (services.embedShowing && embedRegistry) setZoom(embedRegistry, step);
      else dispatch({ type: 'SET_ZOOM', zoom: step });
    });
  });

  const toolChoices: ToolbarChoice[] = [];
  for (const item of menus.find((menu) => menu.id === 'tools')?.items ?? []) {
    if (!item.id.startsWith('tool-')) continue;
    toolChoices.push({
      id: item.id,
      label: item.label,
      enabled: !item.disabled,
      checked: item.checked === true,
      separatorBefore: false,
    });
    if (item.onSelect) run.set(item.id, item.onSelect);
  }
  const activeTool = state.rightPane.activeTool ? findTool(state.rightPane.activeTool) : undefined;

  const shareChoices: ToolbarChoice[] = shareWays.map((way) => {
    run.set(`share:${way.id}`, way.onSelect);
    return {
      id: `share:${way.id}`,
      label: way.label,
      enabled: true,
      checked: false,
      separatorBefore: false,
    };
  });

  const { currentPage } = state;
  const total = state.document?.pageCount ?? 0;
  run.set('page-previous', () => services.goToPage(currentPage - 1));
  run.set('page-next', () => services.goToPage(currentPage + 1));
  run.set('page-go', () => dispatch({ type: 'DIALOG', dialog: 'goto' }));

  const edited = state.document !== null && (hasUnsavedEdits(state) || services.liveEdited);
  const page = state.document ? t('status.page', { current: currentPage, total }) : '';
  const model = toolbarModel({
    rtl: dir === 'rtl',
    leadingPanel,
    title: hasDocument && state.document ? documentStem(state.document.name) : t('app.name'),
    subtitle: !hasDocument ? '' : edited ? `${page} — ${t('shell.edited')}` : page,
    hasDocument,
    organizing,
    markupOffered: services.embedShowing,
    editing: state.edit.active,
    inspectorOffered:
      !state.homeShown && (hasDocument || state.rightPane.activeTool !== null) && !noInspector,
    remoteOffered: remoteAvailable(),
    page: {
      current: currentPage,
      total,
      label: t('edit.goToPage'),
      previous: t('nav.prev'),
      next: t('nav.next'),
    },
    zoom: { title: formatZoom(scale), label: t('zoom.select'), choices: zoomChoices },
    tools: {
      title: activeTool ? t(activeTool.labelKey) : t('menu.tools'),
      label: t('shell.chooseTool'),
      choices: toolChoices,
    },
    share: { label: t('share.label'), choices: shareChoices },
    commands,
  });
  useEffect(() => {
    actions.current = run;
  });

  const spec = available ? JSON.stringify(model) : '';
  useEffect(() => {
    if (!available || spec === sent.current) return;
    sent.current = spec;
    const root = globalThis.document.documentElement;
    invokeHost('glass_toolbar_model', { model: JSON.parse(spec) as unknown })
      .then((has) => {
        if (has === true) root.dataset.nativeToolbar = 'on';
        else delete root.dataset.nativeToolbar;
        setNativeToolbarOn(has === true);
      })
      .catch((error: unknown) => {
        // Sent again with the next change.
        sent.current = '';
        uiLog(`glass: toolbar failed=${String(error)}`);
      });
  }, [available, spec]);

  useEffect(() => {
    if (!available) return;
    return onHostEvent<string>(TOOLBAR_EVENT, (id) => {
      uiLog(`glass: toolbar chose ${id}`);
      actions.current.get(id)?.();
    });
  }, [available]);
}

/**
 * The hook, as something to render: it reads the menus, and they read what the shell provides
 * around its page (the markup bar's switch), so it must stand inside the shell, not in its body.
 */
export function NativeToolbar(): null {
  useNativeToolbar();
  return null;
}
