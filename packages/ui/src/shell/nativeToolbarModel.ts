/**
 * The macOS app's own toolbar (Apple's Liquid Glass buttons over the document), as a model the
 * host draws (`apps/desktop/src-tauri/src/glass_toolbar.rs`). Built from the same things the
 * page's toolbar shows (Toolbar.tsx), in the same order, so nothing it offers is lost.
 */

export interface ToolbarChoice {
  id: string;
  label: string;
  enabled: boolean;
  checked: boolean;
  separatorBefore: boolean;
}

export interface ToolbarItem {
  id: string;
  kind: 'button' | 'menu' | 'flex' | 'space' | 'gap' | 'label';
  /** A gap's width in points. */
  width?: number;
  /** A system symbol's name; empty for none. */
  symbol: string;
  label: string;
  /** Words on the button itself; empty for none. */
  title: string;
  enabled: boolean;
  on: boolean;
  choices: ToolbarChoice[];
}

export interface ToolbarModel {
  items: ToolbarItem[];
  title: string;
  subtitle: string;
  /** The system's own title steps aside: a `label` item carries the name. */
  hideTitle: boolean;
}

/** A command the toolbar can show: what the menu bar's model says of it. */
export interface ToolbarCommand {
  label: string;
  enabled: boolean;
  on: boolean;
}

export interface ToolbarInput {
  rtl: boolean;
  title: string;
  subtitle: string;
  /** Where a full-height glass panel on the window's left ends, in points; null with none. */
  leadingPanel: number | null;
  hasDocument: boolean;
  /** The page grid: no pages strip, zoom or find there. */
  organizing: boolean;
  /** EmbedPDF shows the page, so its markup bar can be asked for. */
  markupOffered: boolean;
  editing: boolean;
  inspectorOffered: boolean;
  remoteOffered: boolean;
  page: { current: number; total: number; label: string; previous: string; next: string };
  zoom: { title: string; label: string; choices: ToolbarChoice[] };
  tools: { title: string; label: string; choices: ToolbarChoice[] };
  share: { label: string; choices: ToolbarChoice[] };
  /** By the menu bar's ids: left-pane, zoom-in, zoom-out, markup, edit-mode, undo, redo, find, read-aloud, save, present, phone-remote, right-pane. */
  commands: Readonly<Record<string, ToolbarCommand | undefined>>;
}

const SYMBOLS: Readonly<Record<string, string>> = {
  'zoom-in': 'plus.magnifyingglass',
  'zoom-out': 'minus.magnifyingglass',
  markup: 'pencil.tip.crop.circle',
  'edit-mode': 'pencil.line',
  undo: 'arrow.uturn.backward',
  redo: 'arrow.uturn.forward',
  find: 'magnifyingglass',
  'read-aloud': 'speaker.wave.2',
  save: 'square.and.arrow.down',
  present: 'play.rectangle',
  'phone-remote': 'iphone',
};

/** Where the toolbar's first item stands with no title, in points from the window's left (past the window's buttons). */
export const TOOLBAR_LEAD = 84;
/** The room kept between a glass panel and the toolbar's first item. */
const PANEL_CLEAR = 12;

let spaces = 0;
const flex = (): ToolbarItem => ({
  id: `flex-${(spaces += 1)}`,
  kind: 'flex',
  symbol: '',
  label: '',
  title: '',
  enabled: true,
  on: false,
  choices: [],
});
const space = (): ToolbarItem => ({
  id: `space-${(spaces += 1)}`,
  kind: 'space',
  symbol: '',
  label: '',
  title: '',
  enabled: true,
  on: false,
  choices: [],
});

/**
 * The toolbar for what is on screen. The system lays a toolbar out by the Mac's own language, so
 * for an Arabic interface on an English Mac the order is turned here: the side bar's button sits
 * at the side the side bar is on.
 */
export function toolbarModel(input: ToolbarInput): ToolbarModel {
  spaces = 0;
  const { rtl, commands } = input;
  const command = (id: string, symbol = SYMBOLS[id] ?? ''): ToolbarItem[] => {
    const found = commands[id];
    if (!found) return [];
    return [
      {
        id,
        kind: 'button',
        symbol,
        label: found.label,
        title: '',
        enabled: found.enabled,
        on: found.on,
        choices: [],
      },
    ];
  };
  const menu = (
    id: string,
    symbol: string,
    from: { label: string; title?: string; choices: ToolbarChoice[] },
  ): ToolbarItem[] =>
    from.choices.length === 0
      ? []
      : [
          {
            id,
            kind: 'menu',
            symbol,
            label: from.label,
            title: from.title ?? '',
            enabled: true,
            on: false,
            choices: from.choices,
          },
        ];
  // The pane at the reading start is on the left in English and on the right in Arabic.
  const startSide = rtl ? 'sidebar.right' : 'sidebar.left';
  const endSide = rtl ? 'sidebar.left' : 'sidebar.right';
  const back = rtl ? 'chevron.right' : 'chevron.left';
  const onward = rtl ? 'chevron.left' : 'chevron.right';

  const items: ToolbarItem[] = [];
  // A glass panel runs up the window's left side with the window's buttons in it: the toolbar
  // starts past it, and the document's name with it (the system would write it over the panel).
  const pastPanel = !rtl && input.hasDocument && input.leadingPanel !== null;
  if (pastPanel) {
    items.push(
      {
        id: 'panel-gap',
        kind: 'gap',
        width: Math.max(0, (input.leadingPanel ?? 0) + PANEL_CLEAR - TOOLBAR_LEAD),
        symbol: '',
        label: '',
        title: '',
        enabled: true,
        on: false,
        choices: [],
      },
      {
        id: 'window-title',
        kind: 'label',
        symbol: '',
        label: input.title,
        title: input.title,
        enabled: true,
        on: false,
        choices: [],
      },
    );
  }
  if (input.hasDocument) {
    items.push(...command('left-pane', startSide), flex());
    if (!input.organizing) {
      const { current, total } = input.page;
      items.push(
        {
          id: 'page-previous',
          kind: 'button',
          symbol: back,
          label: input.page.previous,
          title: '',
          enabled: current > 1,
          on: false,
          choices: [],
        },
        {
          id: 'page-go',
          kind: 'button',
          symbol: '',
          label: input.page.label,
          title: `${current} / ${total}`,
          enabled: true,
          on: false,
          choices: [],
        },
        {
          id: 'page-next',
          kind: 'button',
          symbol: onward,
          label: input.page.next,
          title: '',
          enabled: current < total,
          on: false,
          choices: [],
        },
        space(),
        ...command('zoom-out'),
        ...menu('zoom', '', input.zoom),
        ...command('zoom-in'),
      );
    }
    items.push(flex());
    if (input.markupOffered) items.push(...command('markup'));
    items.push(...command('edit-mode'));
    if (input.editing) items.push(...command('undo'), ...command('redo'));
    items.push(space());
  } else {
    items.push(flex());
  }
  items.push(...menu('tools', 'wrench.and.screwdriver', input.tools));
  if (input.hasDocument) {
    items.push(space());
    if (!input.organizing) items.push(...command('find'), ...command('read-aloud'));
    items.push(
      ...command('save'),
      ...menu('share', 'square.and.arrow.up', input.share),
      space(),
      ...command('present'),
    );
  }
  if (input.remoteOffered) items.push(...command('phone-remote'));
  if (input.inspectorOffered) items.push(space(), ...command('right-pane', endSide));
  return {
    items: rtl ? [...items].reverse() : items,
    title: input.title,
    subtitle: input.subtitle,
    hideTitle: pastPanel,
  };
}
