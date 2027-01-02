import { Check, FileText, FolderOpen, MessageSquareText, Search, Square, Trash2, X } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useConfirm } from '../components/ConfirmDialog';
import { invokeHost, isTauriHost } from '../core/host-tauri';
import { describeDate } from '../home/dates';
import { useI18n } from '../i18n/useT';
import { AnswerText } from './AnswerText';
import { forgetTurn, forgetTurns, JOURNAL_KEY, readJournal, searchTurns } from './journal';
import type { Turn, TurnFile, TurnStep } from './journal';

/** Requests shown at first, and added by each "Show older". */
export const HISTORY_PAGE = 10;
/** An answer longer than this is folded until it is asked for. */
const FOLD_AT = 320;

const END_WORDS = { done: 'ask.plan.end.done', answered: 'ask.plan.end.answered', failed: 'ask.plan.end.failed', stopped: 'ask.plan.end.stopped' } as const;

function Mark({ end }: { end: TurnStep['end'] }) {
  return end === 'done' ? <Check /> : end === 'answered' ? <MessageSquareText /> : end === 'failed' ? <X /> : <Square />;
}

/**
 * Settings › AI › Ask ZOOD › History: every request as it was kept
 * (`journal.ts`), the newest first. Each shows what was asked, its steps
 * with a tick, a cross or neither (words) and the proof or the reason, its answer, and the
 * files it made, which open from here on a later day too: the host opens
 * only a file it wrote down as made by Ask ZOOD (`ask/made.rs`), and one
 * that has since been moved or deleted is said to be gone. The list is
 * searched by its words, one request is deleted, or all of them cleared;
 * the files themselves stay where they are. Nothing here leaves the
 * computer.
 */
export function AskHistory() {
  const { t, lang } = useI18n();
  const confirm = useConfirm();
  const searchId = useId();
  const [journal, setJournal] = useState(() => readJournal());
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(HISTORY_PAGE);
  const [unfolded, setUnfolded] = useState<number | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const desktop = isTauriHost();

  // The island keeps a request in a window of its own: this list reads it again when that happens.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === JOURNAL_KEY) setJournal(readJournal());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const found = useMemo(() => searchTurns(journal, query), [journal, query]);
  const list = found.slice(0, shown);

  const open = (file: TurnFile, reveal: boolean) => {
    setGone(null);
    void invokeHost('ask_made_open', { path: file.path, reveal }).catch(() => setGone(file.path));
  };
  const remove = (turn: Turn) => {
    forgetTurn(turn.at);
    setJournal(readJournal());
  };
  const clear = async () => {
    if (!(await confirm.ask({ title: t('ask.history.clear'), body: t('ask.history.clearConfirm'), action: t('ask.history.clear') }))) return;
    forgetTurns();
    setQuery('');
    setShown(HISTORY_PAGE);
    setJournal(readJournal());
  };

  return (
    <div className="ask-history">
      {confirm.dialog}
      <div className="prefs-part">
        <h4 className="prefs-subhead">{t('ask.history.title')}</h4>
        <p className="tool-panel-note">{t('ask.history.lead')}</p>
      </div>
      {journal.turns.length === 0 ? (
        <p className="tool-panel-note ask-history-note">{t('ask.history.empty')}</p>
      ) : (
        <>
          <div className="ask-history-bar">
            <label className="ask-history-search" htmlFor={searchId}>
              <Search aria-hidden="true" />
              <span className="sr-only">{t('ask.history.search')}</span>
              <input
                id={searchId}
                className="text-input"
                type="search"
                dir="auto"
                value={query}
                placeholder={t('ask.history.search')}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setShown(HISTORY_PAGE);
                }}
              />
            </label>
            <span className="ask-history-count" role="status">
              {t('ask.history.count', { count: found.length })}
            </span>
            <button type="button" className="prefs-button is-danger" onClick={() => void clear()}>
              {t('ask.history.clear')}
            </button>
          </div>
          {found.length === 0 && <p className="tool-panel-note ask-history-note">{t('ask.history.none')}</p>}
          <ol className="ask-history-list">
            {list.map((turn) => {
              const answer = turn.text.trim();
              const said = turn.say.trim();
              const folds = answer.length > FOLD_AT;
              const folded = folds && unfolded !== turn.at;
              return (
                <li key={turn.at} className="ask-history-turn">
                  <div className="ask-history-head">
                    <span className="ask-history-when">{describeDate(turn.at, lang, t, undefined, true)}</span>
                    <button type="button" className="prefs-button" aria-label={t('ask.history.deleteOne', { words: turn.words.slice(0, 60) })} onClick={() => remove(turn)}>
                      <Trash2 aria-hidden="true" /> {t('ask.history.delete')}
                    </button>
                  </div>
                  <p className="ask-history-words" dir="auto">
                    {turn.words}
                  </p>
                  {turn.steps && turn.steps.length > 0 && (
                    <ul className="ask-history-steps">
                      {turn.steps.map((step, i) => (
                        <li key={i} className={`is-${step.end}`}>
                          <span className="ask-history-mark" role="img" aria-label={t(END_WORDS[step.end])}>
                            <Mark end={step.end} />
                          </span>
                          <span className="ask-history-step" dir="auto">
                            <strong>{step.label}</strong>
                            {step.note && <span className="ask-history-proof">{step.note}</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {said && said !== answer && (
                    <p className="ask-history-say" dir="auto">
                      {said}
                    </p>
                  )}
                  {answer && (
                    <div className={folded ? 'ask-history-answer is-folded' : 'ask-history-answer'}>
                      <AnswerText text={answer} />
                    </div>
                  )}
                  {folds && (
                    <button type="button" className="prefs-link" aria-expanded={!folded} onClick={() => setUnfolded(folded ? turn.at : null)}>
                      {t(folded ? 'ask.history.showAll' : 'ask.history.showLess')}
                    </button>
                  )}
                  {turn.files && turn.files.length > 0 && (
                    <ul className="ask-history-files" aria-label={t('ask.plan.files')}>
                      {turn.files.map((file) => (
                        <li key={file.path}>
                          <FileText aria-hidden="true" />
                          <span className="ask-history-file" dir="auto" title={file.path}>
                            {file.name}
                          </span>
                          {desktop && (
                            <span className="ask-history-file-actions">
                              <button type="button" className="prefs-button" onClick={() => open(file, false)}>
                                {t('ask.made.open')}
                              </button>
                              <button type="button" className="prefs-button" onClick={() => open(file, true)}>
                                <FolderOpen aria-hidden="true" /> {t('ask.made.show')}
                              </button>
                            </span>
                          )}
                          {gone === file.path && (
                            <span className="ask-history-gone" role="alert">
                              {t('ask.made.gone')}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
          {found.length > shown && (
            <button type="button" className="prefs-button ask-history-more" onClick={() => setShown(shown + HISTORY_PAGE)}>
              {t('ask.history.more')}
            </button>
          )}
        </>
      )}
    </div>
  );
}
