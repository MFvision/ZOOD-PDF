import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useAppState, useServices } from '../state/AppContext';
import { useT } from '../i18n/useT';
import { readPageNumber } from './pageNumber';

/** How long the valid range stays under the box after a page that is not there. */
const RANGE_HINT_MS = 3000;

/**
 * Editable current-page box, "3 of 12": commits on Enter or blur, and
 * follows the page on screen while nothing is being typed. It moves whichever view is on screen.
 */
export function PageInput() {
  const { currentPage, document } = useAppState();
  const { goToPage } = useServices();
  const t = useT();
  // What is being typed, until it is sent or given up. The page can change
  // meanwhile (the view still settling after a search, a hand on the wheel):
  // the box then showed that page instead, and Enter went there and not to the
  // number typed (2026-12-31).
  const [typed, setTyped] = useState<string | null>(null);
  const value = typed ?? String(currentPage);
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
    const page = readPageNumber(value, total);
    setTyped(null);
    if (typeof page === 'number') {
      setRangeHint(0);
      goToPage(page);
      return;
    }
    if (page === 'out-of-range' && total > 0) setRangeHint((n) => n + 1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      setTyped(null);
    }
  };

  return (
    <span className="page-input-wrap">
      <input
        className="text-input page-input"
        type="text"
        inputMode="numeric"
        size={Math.max(1, String(total).length)}
        aria-label={t('nav.pageInput')}
        aria-invalid={rangeHint > 0 || undefined}
        value={value}
        onChange={(event) => {
          setTyped(event.target.value);
          // Typing again: the hint has been read.
          setRangeHint(0);
        }}
        // Left as it was, it goes nowhere.
        onBlur={() => typed !== null && commit()}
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
