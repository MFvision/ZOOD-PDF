import { useEffect, useId, useState } from 'react';
import type { CSSProperties } from 'react';
import { CircleStop, Download, FileOutput } from 'lucide-react';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { useT } from '../i18n/useT';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { saveBytes } from '../state/saveFile';
import { DEFAULT_RESOLUTION, EXPORT_FORMATS, IMAGE_FORMATS, RESOLUTIONS, isImageFormat } from './formats';
import type { ExportFormat, ImageFormat } from './formats';
import { beginExport, endExport, exportProgress, stopExport, useExportRun } from './exportRun';
import { exportCurrentFile } from './runExport';
import type { SlideMode, WordMode } from './runExport';
import type { SheetMode } from './tables';
import './export.css';
import { OpenFirst } from '../tools/OpenFirst';

/**
 * Export: the document's content in another format, with Arabic in reading
 * order. The text is Warraq's core's, read from the file as it stands now
 * (`exportCurrentFile`), so what was redacted stays out of every export.
 */
export function ExportPanel() {
  const t = useT();
  const state = useAppState();
  const dispatch = useAppDispatch();
  const services = useServices();
  const id = useId();
  const [format, setFormat] = useState<ExportFormat>('docx');
  const [dpi, setDpi] = useState<number>(DEFAULT_RESOLUTION);
  // Page images are one choice in the list, with their kind of picture beside it.
  const [picture, setPicture] = useState<ImageFormat>('png');
  const [sheets, setSheets] = useState<SheetMode>('page');
  const [slides, setSlides] = useState<SlideMode>('picture');
  const [words, setWords] = useState<WordMode>('layout');
  // Kept outside the panel (`exportRun.ts`): leaving and coming back shows the
  // export still under way, rather than an idle panel that starts another.
  const exportRun = useExportRun();
  const { progress } = exportRun;
  // Set when this copy needs a password the app does not have: one set in Protect.
  const [locked, setLocked] = useState<{ wrong: boolean } | null>(null);
  const [password, setPassword] = useState('');
  // A different file starts afresh: no password asked for, nothing exported yet.
  const documentId = state.document?.id ?? null;
  const [shownFor, setShownFor] = useState(documentId);
  if (shownFor !== documentId) {
    setShownFor(documentId);
    setLocked(null);
    setPassword('');
  }
  // What the last export came to, for this document only: another starts afresh.
  const outcome = exportRun.documentId === documentId ? exportRun.outcome : null;
  const running = progress !== null;
  // An export for a document no longer on screen (closed, another tab) stops.
  useEffect(() => {
    if (running && exportRun.documentId !== documentId) stopExport();
  }, [running, exportRun.documentId, documentId]);
  const ready = state.view === 'viewer' && state.document !== null && state.switching === null && !running;

  const run = async (given?: string) => {
    const name = state.document?.name;
    if (!name || documentId === null || running) return;
    const signal = beginExport(documentId, state.document?.pageCount ?? 0);
    if (!signal) return;
    let ended: Parameters<typeof endExport>[1] = null;
    try {
      const result = await exportCurrentFile(
        services,
        {
          format,
          dpi,
          sheets,
          slides,
          words,
          name,
          pageLabel: (page) => t('viewer.page', { page }),
          tableLabel: (n) => t('export.tableLabel', { n }),
          pagesWord: t('export.pagesWord'),
          onProgress: (done, total) => exportProgress(signal, done, total),
          signal,
        },
        given ?? services.documentPassword,
      );
      setLocked(null);
      if (!result) {
        ended = { kind: 'noText' };
        return;
      }
      if (await saveBytes(result.bytes, result.fileName, result.kind)) {
        ended = { kind: 'done', name: result.fileName, reduced: result.reduced, ...(result.open && { open: true }) };
      }
    } catch (error) {
      if (signal.aborted) return;
      if ((error as { code?: string } | null)?.code === 'E_PASSWORD') {
        setLocked({ wrong: given !== undefined });
        return;
      }
      dispatch({ type: 'DOCUMENT_FAILED', error: 'export.failed' });
    } finally {
      endExport(signal, ended);
    }
  };

  const status = progress
    ? t('export.progress', { page: Math.min(progress.done + 1, progress.total), total: progress.total })
    : outcome?.kind === 'done'
      ? `${t('export.done', { name: outcome.name })}${outcome.open ? ` ${t('export.open')}` : ''}`
      : outcome?.kind === 'stopped'
        ? t('export.stopped')
        : '';

  return (
    <div className="tool-panel">
      <h3>
        <Icon of={FileOutput} />
        {t('tool.export')}
      </h3>
      {state.document === null && <OpenFirst create />}
      <p className="tool-panel-note">{t('export.intro')}</p>
      <fieldset className="export-formats" disabled={running}>
        <legend>{t('export.format')}</legend>
        {EXPORT_FORMATS.filter((info) => !isImageFormat(info.id) || info.id === 'png').map((info) => {
          // The page images' entry speaks for the kind of picture chosen.
          const shown = info.id === 'png' ? (EXPORT_FORMATS.find((one) => one.id === picture) ?? info) : info;
          return (
            <label key={info.id} className="export-format">
              <input
                type="radio"
                name={`${id}-format`}
                value={shown.id}
                checked={format === shown.id}
                onChange={() => setFormat(shown.id)}
                aria-labelledby={`${id}-${info.id}`}
                aria-describedby={`${id}-${info.id}-note`}
              />
              <span id={`${id}-${info.id}`} className="export-format-name">
                {t(shown.labelKey)}
              </span>
              <span id={`${id}-${info.id}-note`} className="export-format-note">
                {t(shown.noteKey)}
              </span>
            </label>
          );
        })}
      </fieldset>
      {isImageFormat(format) && (
        <div className="export-picture" role="radiogroup" aria-label={t('export.imageType')}>
          <span className="export-picture-label">{t('export.imageType')}</span>
          <span className="export-picture-switch" style={{ '--at': IMAGE_FORMATS.indexOf(picture) } as CSSProperties}>
            {IMAGE_FORMATS.map((kind) => (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={picture === kind}
                className="export-picture-choice"
                disabled={running}
                onClick={() => {
                  setPicture(kind);
                  setFormat(kind);
                }}
              >
                {kind.toUpperCase()}
              </button>
            ))}
          </span>
          <span className="export-picture-hint">{t('export.imageTypeHint')}</span>
        </div>
      )}
      {isImageFormat(format) && (
        <label className="export-resolution">
          <span>{t('export.resolution')}</span>
          <select className="select" value={dpi} disabled={running} onChange={(event) => setDpi(Number(event.target.value))}>
            {RESOLUTIONS.map((value) => (
              <option key={value} value={value}>
                {t('export.dpi', { dpi: value })}
              </option>
            ))}
          </select>
        </label>
      )}
      {format === 'xlsx' && (
        <label className="export-resolution">
          <span>{t('export.sheets')}</span>
          <select className="select" value={sheets} disabled={running} onChange={(event) => setSheets(event.target.value as SheetMode)}>
            <option value="page">{t('export.sheetsPage')}</option>
            <option value="table">{t('export.sheetsTable')}</option>
          </select>
        </label>
      )}
      {format === 'docx' && (
        <label className="export-resolution">
          <span>{t('export.words')}</span>
          <select className="select" value={words} disabled={running} onChange={(event) => setWords(event.target.value as WordMode)}>
            <option value="layout">{t('export.wordsLayout')}</option>
            <option value="text">{t('export.wordsText')}</option>
          </select>
        </label>
      )}
      {format === 'pptx' && (
        <label className="export-resolution">
          <span>{t('export.slides')}</span>
          <select className="select" value={slides} disabled={running} onChange={(event) => setSlides(event.target.value as SlideMode)}>
            <option value="picture">{t('export.slidesPicture')}</option>
            <option value="text">{t('export.slidesText')}</option>
          </select>
        </label>
      )}
      {locked && (
        <form noValidate
          className="export-unlock"
          onSubmit={(event) => {
            event.preventDefault();
            if (password.length > 0) void run(password);
          }}
        >
          <p className="tool-panel-note">{t('export.password')}</p>
          <label className="field">
            <span>{t('password.label')}</span>
            <input
              className="text-input"
              type="password"
              dir="auto"
              autoComplete="off"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {locked.wrong && (
            <p className="field-error" role="alert">
              {t('password.wrong')}
            </p>
          )}
        </form>
      )}
      <div className="tool-actions">
        <IconButton
          label={t('export.go')}
          icon={<Icon of={Download} />}
          showLabel
          variant="primary"
          disabled={!ready || (locked !== null && password.length === 0)}
          onClick={() => void run(locked ? password : undefined)}
        />
        {running && <IconButton label={t('export.stop')} icon={<Icon of={CircleStop} />} showLabel onClick={stopExport} />}
      </div>
      <p className="tool-panel-note" role="status">
        {status}
      </p>
      {outcome?.kind === 'done' && outcome.reduced && <p className="tool-panel-note">{t('export.reduced')}</p>}
      {outcome?.kind === 'noText' && (
        <p className="export-alert" role="alert">
          {t('export.noText')}
        </p>
      )}
      {services.pendingRedactions > 0 && <p className="export-alert">{t('export.pendingRedactions')}</p>}
    </div>
  );
}
