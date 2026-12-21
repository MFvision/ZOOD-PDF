import { useEffect, useRef } from 'react';
import { embedScroller, focusPagesIfIdle } from '../embed/embedControl';
import { readingKey, readOn, wheelTurner } from '../embed/readingKeys';
import { useServices } from '../state/AppContext';
import { isEditable } from './typing';

/** What keeps the reading keys for itself when it has the focus. */
const OWN_KEYS = 'input, textarea, select, button, a[href], [contenteditable="true"], [role="button"], [role="listbox"], [role="option"], [role="textbox"]';

/**
 * The wheel, Page Down and Up, Space, Home, End and the arrows on the pages
 * of EmbedPDF's view (`embed/readingKeys.ts`): they turn the page in "One
 * page at a time", and read on when the keyboard is nowhere.
 *
 * Only for a key pressed on the pages or on nothing: in a field, on a button,
 * in a menu, a pane or a dialog, the key is that control's.
 */
export function useReadingKeys(): void {
  const { embedRegistry, embedShowing } = useServices();
  const showing = useRef(embedShowing);
  useEffect(() => {
    showing.current = embedShowing;
  }, [embedShowing]);

  useEffect(() => {
    if (!embedRegistry) return;
    const registry = embedRegistry;
    const onWheel = wheelTurner(registry);
    const wheel = (event: WheelEvent) => {
      if (showing.current) onWheel(event);
    };
    const key = (event: KeyboardEvent) => {
      if (!showing.current || event.defaultPrevented) return;
      const reading = readingKey(event);
      if (!reading) return;
      const scroller = embedScroller();
      if (!scroller) return;
      const path = event.composedPath();
      const target = path[0];
      // On the pages, and not in something on them that has keys of its own: a form's field, a list, a button.
      const onPages =
        path.includes(scroller) && !(target instanceof Element && target.closest(OWN_KEYS) !== null) && !isEditable(target as Element);
      // On nothing: the window itself, or EmbedPDF's own frame around the pages.
      const idle = target === document.body || target === document.documentElement;
      if (!onPages && !idle) return;
      if (document.querySelector('dialog[open], [role="menu"]')) return;
      if (!readOn(registry, reading, onPages)) return;
      event.preventDefault();
      event.stopPropagation();
      if (idle) focusPagesIfIdle();
    };
    window.addEventListener('wheel', wheel, { capture: true, passive: true });
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('wheel', wheel, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [embedRegistry]);
}
