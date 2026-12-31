import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useAppState, useServices } from '../state/AppContext';
import { useT } from '../i18n/useT';
import { headedPage } from '../home/pendingPage';
import { readPageNumber } from './pageNumber';

/** How long the valid range stays under the box after a page that is not there. */
const RANGE_HINT_MS = 3000;
/** How long a number selected in the box is left as it is, once the pages have stopped passing. */
const SELECTED_MS = 1000;

/**
 * Editable current-page box, "3 of 12": commits on Enter or blur and re-syncs
 * when the page changes. It moves whichever view is on screen.
 */
export function PageInput() {
  const { currentPage, document } = useAppState();
  const { goToPage } = useServices();
  const t = useT();
  const [value, setValue] = useState(String(currentPage));
  // Being typed, and not asked for yet. The view may still be on its way to the
  // page before: its number written over the one being typed sent the person
  // back there on Enter (break-test, 2026-12-31).
  const [typing, setTyping] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const late = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reselect = useRef(false);
  // The page passing by is written in before anything is drawn, but not over a
  // number selected to be typed over: that drops the selection, and the 7
  // typed next made 47 of it, or was lost if it came at that instant
  // (break-test, 2026-12-31). Then it waits until the pages have stopped.
  useLayoutEffect(() => {
    const selected = () => {
      const box = input.current;
      return box !== null && box === globalThis.document.activeElement && box.value !== '' && box.selectionStart === 0 && box.selectionEnd === box.value.length;
    };
    if (typing) return undefined;
    if (!selected()) {
      setValue(String(currentPage));
      return undefined;
    }
    late.current = setTimeout(() => {
      reselect.current = selected();
      setValue(String(currentPage));
    }, SELECTED_MS);
    return () => clearTimeout(late.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new page writes over the box, not the end of typing
  }, [currentPage]);
  useLayoutEffect(() => {
    if (reselect.current) input.current?.select();
    reselect.current = false;
  }, [value]);
  const total = document?.pageCount ?? 0;

  // Shown under the box after a page that is not in the file: before, 999 or
  // 0 snapped back with no hint of the valid range (sweep 2026-12-21, D8).
  // A count, not a flag, so a second wrong page keeps it up for the full time again.
  const [rangeHint, setRangeHint] = useState(0);
  useEffect(() => {
    if (rangeHint === 0) return;
    const timer = setTimeout(() => setRangeHint(0), RANGE_HINT_MS);
    return () => clearTimeout(timer);
  }, [rangeHint]);

  const commit = () => {
    clearTimeout(late.current);
    setTyping(false);
    // Enter with nothing typed: the page the view is on its way to, not the one it is passing.
    const page = readPageNumber(typing ? value : String(headedPage() ?? value), total);
    if (typeof page === 'number') {
      setRangeHint(0);
      goToPage(page);
      return;
    }
    setValue(String(currentPage));
    if (page === 'out-of-range' && total > 0) setRangeHint((n) => n + 1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      setTyping(false);
      setValue(String(currentPage));
    }
  };

  return (
    <span className="page-input-wrap">
      <input
        ref={input}
        className="text-input page-input"
        type="text"
        inputMode="numeric"
        size={Math.max(1, String(total).length)}
        aria-label={t('nav.pageInput')}
        aria-invalid={rangeHint > 0 || undefined}
        value={value}
        onChange={(event) => {
          clearTimeout(late.current);
          setTyping(true);
          setValue(event.target.value);
          // Typing again: the hint has been read.
          setRangeHint(0);
        }}
        // Only a number typed: the page it happened to show is not asked for.
        onBlur={() => typing && commit()}
        onKeyDown={onKeyDown}
      />
      <span className="page-total" aria-hidden="true">
        {t('shell.pageOf', { total })}
      </span>
      {rangeHint > 0 && (
        <span key={rangeHint} className="page-input-hint" role="status">
          {t('nav.pageRange', { total })}
        </span>
      )}
    </span>
  );
}
