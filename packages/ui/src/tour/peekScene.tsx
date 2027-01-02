import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileText, Folder } from 'lucide-react';
import { Icon } from '../components/Icon';
import { useI18n } from '../i18n/useT';
import './peekScene.css';

/**
 * The tour's practice for Quick View (`src-tauri/src/quick_view/`, Windows):
 * a small stand-in for File Explorer. Click a file, press Space, and what is
 * in it shows; the arrow keys go to the next file; Space or Esc closes. It
 * works by the same rules as the real one, and touches no file.
 */

const FILES = ['tour.mock.file', 'tour.mock.file2', 'tour.mock.file3'] as const;
/** How many lines each practice file's page shows, so the three look different. */
const LINES = [7, 4, 6];

export function SpacePractice() {
  const { t } = useI18n();
  const [picked, setPicked] = useState(0);
  const [open, setOpen] = useState(false);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault();
      setOpen((now) => !now);
    } else if (event.key === 'Escape' && open) {
      // Only the practice closes: the tour itself stays.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setPicked((now) => Math.max(0, Math.min(FILES.length - 1, now + (event.key === 'ArrowDown' ? 1 : -1))));
    }
  };

  return (
    <div className="tour-split">
      <div>
        <p className="tour-note">{t('tour.quick.spaceHow')}</p>
        <p className="tour-note">{t('tour.quick.spaceReal')}</p>
        <button type="button" className="peek-practice-key" aria-pressed={open} onClick={() => setOpen((now) => !now)}>
          {t('tour.quick.spaceKey')}
        </button>
      </div>
      <div className="tour-stage">
        <div className="files-mock peek-practice" data-phase="1" data-open={open ? 'true' : undefined}>
          <div className="files-head">
            <Icon of={Folder} size={14} />
            <span>File Explorer</span>
          </div>
          <div className="peek-practice-list" role="listbox" tabIndex={0} aria-label={t('tour.quick.spaceList')} aria-activedescendant={`peek-practice-${picked}`} onKeyDown={onKey}>
            {FILES.map((name, index) => (
              <span
                key={name}
                id={`peek-practice-${index}`}
                role="option"
                aria-selected={picked === index}
                className={picked === index ? 'files-row is-picked' : 'files-row'}
                onClick={() => setPicked(index)}
              >
                <Icon of={FileText} size={14} />
                {t(name)}
              </span>
            ))}
          </div>
          {open ? (
            <div className="peek-practice-window" role="img" aria-label={t('tour.quick.spaceShown', { name: t(FILES[picked] ?? FILES[0]) })}>
              <strong>{t(FILES[picked] ?? FILES[0])}</strong>
              <div className="peek-practice-page" aria-hidden="true">
                {Array.from({ length: LINES[picked] ?? 5 }, (_, line) => (
                  <i key={line} />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
