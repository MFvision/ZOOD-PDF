import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { Copy, TextSelect } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ContextMenu } from '../components/ContextMenu';
import type { ContextMenuItem } from '../components/ContextMenu';
import { Icon } from '../components/Icon';
import { useT } from '../i18n/useT';
import { capability, embedScroller } from './embedControl';
import { selectAllIn } from './selectAll';

/**
 * The right-click menu of the pages in the reading view: Copy and Select all,
 * as on any page of text. EmbedPDF has no menu there, so a right-click showed
 * the browser's own (Back, Reload, Print…) and nothing that copies.
 *
 * In a form's field the menu stays the field's own: Paste lives there.
 */

/** What keeps its own right-click menu. */
const OWN_MENU = 'input, textarea, select, [contenteditable="true"]';

interface Selection {
  forDocument(documentId: string): {
    getState(): { selection: unknown };
    copyToClipboard(): void;
  };
}
interface Documents {
  getActiveDocumentId(): string | null;
}

/** The selection of the file on screen, or null when the viewer has none yet. */
function selectionOf(registry: PluginRegistry) {
  const id = capability<Documents>(registry, 'document-manager')?.getActiveDocumentId();
  if (!id) return null;
  try {
    return capability<Selection>(registry, 'selection')?.forDocument(id) ?? null;
  } catch {
    return null;
  }
}

/** Whether a right-click with this path is on the pages, and not in a field on them. */
export function onPages(path: readonly EventTarget[], scroller: HTMLElement | null): boolean {
  if (!scroller || !path.includes(scroller)) return false;
  const target = path[0];
  return !(target instanceof Element && target.closest(OWN_MENU) !== null);
}

export function EmbedTextMenu({ host, registry }: { host: HTMLElement | null; registry: PluginRegistry | null }) {
  const t = useT();
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; canCopy: boolean } | null>(null);

  useEffect(() => {
    if (!host || !registry) return undefined;
    // The right button's press is not the viewer's: its own handler took it
    // for a click and cleared the selection the menu was asked for.
    const onPress = (event: PointerEvent) => {
      if (event.button === 2 && onPages(event.composedPath(), embedScroller())) event.stopPropagation();
    };
    const onMenu = (event: MouseEvent) => {
      if (event.defaultPrevented || !onPages(event.composedPath(), embedScroller())) return;
      event.preventDefault();
      const selected = (() => {
        try {
          return Boolean(selectionOf(registry)?.getState().selection);
        } catch {
          return false;
        }
      })();
      const box = host.getBoundingClientRect();
      // The menu key has no point: the middle of the pages.
      const at = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      setMenu({ at, canCopy: selected || selectAllIn(registry).active() });
    };
    host.addEventListener('pointerdown', onPress, true);
    host.addEventListener('contextmenu', onMenu);
    return () => {
      host.removeEventListener('pointerdown', onPress, true);
      host.removeEventListener('contextmenu', onMenu);
    };
  }, [host, registry]);

  const items: ContextMenuItem[] = [
    {
      id: 'copy',
      label: t('edit.copy'),
      icon: <Icon of={Copy} size={14} />,
      disabled: !menu?.canCopy,
      onSelect: () => {
        if (registry) selectionOf(registry)?.copyToClipboard();
      },
    },
    {
      id: 'select-all',
      label: t('edit.selectAll'),
      icon: <Icon of={TextSelect} size={14} />,
      onSelect: () => {
        if (registry) void selectAllIn(registry).selectAll();
      },
    },
  ];
  return <ContextMenu at={menu?.at ?? null} label={t('edit.pageMenu')} items={items} onClose={() => setMenu(null)} />;
}
