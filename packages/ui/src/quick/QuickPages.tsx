import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, FolderOpen, Loader2, Lock, MousePointerClick, Scissors } from 'lucide-react';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { Stepper } from '../components/Stepper';
import { useI18n } from '../i18n/useT';
import type { PageChoice } from '../batch/pages';
import { PAPER_SIZES } from '../batch/steps';
import type { MarksStep, ResizeStep } from '../batch/steps';
import { PagePicker } from './PagePicker';
import type { PageMark } from './PagePicker';
import { MAX_LIST, cutEvery, pointedAt, typedList, wholeChoice } from './pageWork';
import type { PageWork, Picks } from './pageWork';
import type { QuickTool, SplitOptions } from './plan';
import type { ShownFile } from './shownFile';
import { choiceWords } from './words';

/**
 * The document in a quick tool's window, and everything that chooses in it:
 * what is chosen so far, the ways to choose many pages at once, the pages
 * themselves. Where the file does not simply open it says why in the same
 * place, and asks for the password of a protected one.
 */

const WHOLE = ['all', 'odd', 'even'] as const;

/** Whether the pages are the whole of the file, its odd pages or its even ones. */
const isWhole = (which: PageChoice['which'], chosen: ReadonlySet<number>, count: number) => {
  const pages = Array.from({ length: count }, (_, page) => page).filter((page) => which === 'all' || page % 2 === (which === 'odd' ? 0 : 1));
  return pages.length > 0 && pages.length === chosen.size && pages.every((page) => chosen.has(page));
};

/** The watermark of the options, as the pages show it; null when they make none that can be shown. */
function markOf(tool: QuickTool, options: unknown): PageMark | null {
  if (tool.id !== 'watermark') return null;
  const { form } = options as MarksStep;
  const text = form.watermarkText.trim().slice(0, 200);
  if (form.section !== 'watermark' || !text) return null;
  return { text, size: form.watermarkSize, color: form.color, opacity: form.opacity / 100, rotation: form.rotation, place: form.watermarkPosition };
}

export interface QuickPagesProps {
  tool: QuickTool;
  picks: Picks;
  options: unknown;
  onOptions: (options: unknown) => void;
  /** What the options say about the file shown; null until it is open, and for a tool that takes all of it. */
  work: PageWork | null;
  file: ShownFile;
  name: string;
  several: boolean;
  onPassword: (password: string) => void;
  /** Enter among the pages: what the main button does. */
  onEnter: () => void;
  /** The work has begun. */
  leaving: boolean;
  /** The id of the line that says how to choose, for the button that waits for it. */
  hintId: string;
}

export function QuickPages({ tool, picks, options, onOptions, work, file, name, several, onPassword, onEnter, leaving, hintId }: QuickPagesProps) {
  const { t, lang } = useI18n();
  if (file.is === 'locked') {
    // Protect and Unlock ask for passwords of their own, beside this.
    return picks === 'look' ? null : <Locked key={name} name={name} wrong={file.wrong} onPassword={onPassword} />;
  }
  if (file.is === 'failed') {
    return (
      <div className="quick-instead" role="alert">
        <Icon of={CircleAlert} size={28} className="batch-bad" />
        <p>{t(file.key)}</p>
      </div>
    );
  }
  if (file.is === 'opening') {
    return (
      <div className="quick-instead quick-opening" role="status">
        <Icon of={Loader2} size={24} className="quick-spin" />
        <p>{t('batch.state.opening')}</p>
      </div>
    );
  }

  const { doc } = file;
  const count = doc.pageCount;
  const chosen = work?.chosen ?? NONE;
  const mark = markOf(tool, options);
  const label = picks === 'look' ? t('quick.preview') : t(picks === 'cuts' ? 'quick.cut.places' : 'quick.pick.pages', { name });
  return (
    <>
      {picks !== 'look' && work ? (
        <div className="quick-choosing" inert={leaving}>
          <p className={work.ready ? 'quick-chosen' : 'quick-chosen quick-hint'} role="status">
            {work.ready ? null : <Icon of={picks === 'cuts' ? Scissors : MousePointerClick} size={16} />}
            <span id={hintId}>{choiceWords(picks, work, count, t, lang)}</span>
          </p>
          {picks === 'pages' ? (
            <div className="segmented" role="group" aria-label={t('quick.pick.which')}>
              {WHOLE.map((which) => (
                <button key={which} type="button" className="segmented-item" aria-pressed={isWhole(which, chosen, count)} onClick={() => onOptions(wholeChoice(options, which))}>
                  {t(`quick.pick.${which}`)}
                </button>
              ))}
              <button type="button" className="segmented-item" onClick={() => onOptions(wholeChoice(options, null))}>
                {t('quick.pick.none')}
              </button>
            </div>
          ) : count > 1 || several ? (
            <CutEvery value={(options as SplitOptions).every} most={several ? MOST_EVERY : count - 1} onCut={(every) => onOptions(cutEvery(options, every))} />
          ) : null}
        </div>
      ) : null}
      <PagePicker
        key={doc.id}
        label={label}
        doc={doc}
        picks={picks}
        chosen={chosen}
        onChoose={(pages) => onOptions(pointedAt(picks, options, pages, count, several))}
        onAll={() => onOptions(picks === 'cuts' ? cutEvery(options, 1) : wholeChoice(options, 'all'))}
        onEnter={onEnter}
        fileOf={work?.fileOf}
        paper={tool.id === 'resize' ? PAPER_SIZES[(options as ResizeStep).paper] : null}
        mark={mark}
        leaving={leaving}
      />
    </>
  );
}

const NONE: ReadonlySet<number> = new Set();

/** The most pages in each file there is a use for when the other files of the job may be of any length. */
const MOST_EVERY = 9999;

/** Split: a cut every so many pages, for a file too long to cut by hand. */
function CutEvery({ value, most, onCut }: { value: number; most: number; onCut: (every: number | null) => void }) {
  const { t } = useI18n();
  return (
    <div className="quick-every">
      <label>
        <span>{t('quick.split.everyLabel')}</span>
        <Stepper value={value} min={1} max={Math.max(value, most)} onChange={onCut} dir="ltr" />
      </label>
      <div className="segmented">
        <button type="button" className="segmented-item" onClick={() => onCut(value)}>
          {t('quick.cut.do')}
        </button>
        <button type="button" className="segmented-item" onClick={() => onCut(null)}>
          {t('quick.pick.none')}
        </button>
      </div>
    </div>
  );
}

/** A protected file: its password, asked for where its pages will be. */
function Locked({ name, wrong, onPassword }: { name: string; wrong: number; onPassword: (password: string) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  // Each wrong password is said once it has been tried, and no longer than until the next is begun.
  const [seen, setSeen] = useState(wrong);
  return (
    <form noValidate
      className="quick-instead"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text) return;
        setSeen(wrong);
        onPassword(text);
      }}
    >
      <Icon of={Lock} size={28} />
      <p>{t('password.body', { name })}</p>
      <div className="quick-unlock">
        <label className="field">
          <span>{t('password.label')}</span>
          <input
            className="text-input"
            type="password"
            autoComplete="off"
            autoFocus
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setSeen(wrong);
            }}
          />
        </label>
        <IconButton label={t('password.open')} icon={<Icon of={FolderOpen} />} showLabel variant="primary" type="submit" disabled={!text} />
      </div>
      {wrong > seen ? (
        <p className="quick-problem" role="alert">
          {t('password.wrong')}
        </p>
      ) : null}
    </form>
  );
}

/** How long a list may stay unreadable while it is typed ("12-1", on the way to "12-15") before it is said. */
const TYPING_MS = 500;

/**
 * The same choice as a list of page numbers, for those who would rather
 * type it. Beside it stands what is wrong with it, or else `note`.
 */
export function PagesList({ picks, options, onOptions, onEnter, work, count, problemId, note }: { picks: 'pages' | 'cuts'; options: unknown; onOptions: (options: unknown) => void; onEnter: () => void; work: PageWork; count: number; problemId: string; note: ReactNode }) {
  const { t } = useI18n();
  const id = useId();
  const { trouble } = work;
  const [said, setSaid] = useState<PageWork['trouble']>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setSaid(trouble), trouble ? TYPING_MS : 0);
    return () => window.clearTimeout(timer);
  }, [trouble]);
  const cuts = picks === 'cuts';
  return (
    <>
      <label className="quick-list-name" htmlFor={id}>
        {t(cuts ? 'quick.split.rangesLabel' : 'batch.pages.listLabel')}
      </label>
      <input
        id={id}
        className="text-input quick-list"
        dir="ltr"
        autoComplete="off"
        spellCheck={false}
        maxLength={MAX_LIST}
        placeholder={cuts ? '1-3, 4-9, 10-' : '1-3, 5, 8-'}
        value={work.typed}
        aria-invalid={trouble !== null}
        onChange={(event) => onOptions(typedList(picks, options, event.target.value))}
        onKeyDown={(event) => event.key === 'Enter' && onEnter()}
      />
      {trouble && said === trouble ? (
        <p id={problemId} className="quick-problem" role="alert">
          {trouble === 'past' ? t('quick.pick.past', { total: count }) : t(cuts ? 'quick.problem.split' : 'batch.problem.pages')}
        </p>
      ) : (
        note
      )}
    </>
  );
}
