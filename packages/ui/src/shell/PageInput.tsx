import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useAppState, useServices } from '../state/AppContext';
import { useT } from '../i18n/useT';
import { readPageNumber } from './pageNumber';

/** How long the valid range stays under the box after a page that is not there. */
const RANGE_HINT_MS = 3000;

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
  const reselect = useRef(false);
  // The page passing by is written in before anything is drawn. A number
  // selected to be typed over stays selected: a new value drops the selection,
  // and the 7 typed next landed after the old number, as 47 (2026-12-31).
  useLayoutEffect(() => {
    const box = input.current;
    if (typing || !box || box.value === String(currentPage)) return;
    reselect.current = box.value !== '' && box.selectionStart === 0 && box.selectionEnd === box.value.length;
    setValue(String(currentPage));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new page writes over the box, not the end of typing
  }, [currentPage]);
  useLayoutEffect(() => {
    if (!reselect.current) return;
    reselect.current = false;
    if (input.current === globalThis.document.activeElement) input.current?.select();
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
    setTyping(false);
    const page = readPageNumber(value, total);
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
