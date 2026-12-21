import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useAppState, useServices } from '../state/AppContext';
import { useT } from '../i18n/useT';
import { parsePageNumber } from './pageNumber';

/** How long the hint under the box stays. */
const HINT_MS = 4000;

/**
 * Editable current-page box, "3 of 12": commits on Enter or blur and re-syncs
 * when the page changes. It moves whichever view is on screen.
 */
export function PageInput() {
  const { currentPage, document } = useAppState();
  const { goToPage } = useServices();
  const t = useT();
  const [value, setValue] = useState(String(currentPage));
  const [syncedPage, setSyncedPage] = useState(currentPage);
  if (syncedPage !== currentPage) {
    setSyncedPage(currentPage);
    setValue(String(currentPage));
  }
  const total = document?.pageCount ?? 0;

  // A number the file has no page for, or letters: the box said nothing and
  // went back to the page it was on (sweep of 2026-12-21, D8). It says which
  // pages there are.
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (!refused) return;
    const timer = window.setTimeout(() => setRefused(false), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [refused]);

  const commit = () => {
    // Left as it was, or emptied: nothing was asked for.
    if (value.trim() === '' || value.trim() === String(currentPage)) {
      setValue(String(currentPage));
      return;
    }
    const page = parsePageNumber(value, total);
    if (page !== null) {
      setRefused(false);
      goToPage(page);
      // The same page typed in other digits: the box shows it as it does every page.
      setValue(String(page));
    } else {
      setValue(String(currentPage));
      setRefused(true);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      setValue(String(currentPage));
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
        aria-invalid={refused || undefined}
        aria-describedby={refused ? 'page-input-hint' : undefined}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setRefused(false);
        }}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      <span className="page-total" aria-hidden="true">
        {t('shell.pageOf', { total })}
      </span>
      {refused && (
        <span id="page-input-hint" className="page-input-hint" role="status">
          {t('goto.outOfRange', { total })}
        </span>
      )}
    </span>
  );
}
