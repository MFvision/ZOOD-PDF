import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Check, FileSearch, X } from 'lucide-react';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import type { CoreClient } from '../../core/client';
import { isTauriHost, pickPdfFiles } from '../../core/host-tauri';
import { useI18n } from '../../i18n/useT';
import type { TKey } from '../../i18n/messages';
import { useServices } from '../../state/AppContext';
import { SCAN_LIMITS, detailsInText, lessonsFromDocuments } from './extract';
import type { FoundDetail } from './extract';
import { shown } from './learn';
import type { Lesson } from './learn';
import { targetWords } from './wallet';
import type { WalletProfile } from './wallet';

type Line = Lesson & { file: string; chosen: boolean };

/** The first pages of each picked file, read on this device into `found`; a file that cannot be read is passed over. */
async function readDetails(client: CoreClient, files: readonly { name: string; bytes: ArrayBuffer }[]): Promise<Map<string, FoundDetail>> {
  const found = new Map<string, FoundDetail>();
  for (const file of files.slice(0, SCAN_LIMITS.files)) {
    try {
      const doc = await client.open(file.bytes, undefined);
      try {
        const lines: string[] = [];
        for (let page = 0; page < Math.min(doc.pageCount, SCAN_LIMITS.pages) && lines.length < SCAN_LIMITS.lines; page += 1) {
          for (const line of await doc.text_lines(page)) lines.push(line.text);
        }
        detailsInText(lines, file.name, found);
      } finally {
        void doc.free();
      }
    } catch {
      /* locked, damaged or not a PDF: nothing is learnt from it */
    }
  }
  return found;
}

/**
 * Settings › My details › "Find my details in my documents": the person
 * picks PDFs that carry their details; they are read here, on the device,
 * by fixed patterns (`extract.ts`), and what was found is listed with the
 * file it came from. Only what they tick and save is kept.
 */
export function FindInDocuments({ profile, onSave }: { profile: WalletProfile; onSave: (lessons: readonly Lesson[]) => Promise<boolean> }) {
  const { t, lang } = useI18n();
  const { client } = useServices();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [note, setNote] = useState<TKey | null>(null);

  const scan = async (files: readonly { name: string; bytes: ArrayBuffer }[]) => {
    if (files.length === 0) return;
    setBusy(true);
    setNote(null);
    setLines(null);
    try {
      const lessons = lessonsFromDocuments(await readDetails(client, files), profile, (target) => targetWords(target, lang));
      if (lessons.length === 0) setNote('learn.scan.none');
      else setLines(lessons.map((lesson) => ({ ...lesson, chosen: lesson.confident })));
    } catch {
      setNote('learn.scan.failed');
    } finally {
      setBusy(false);
    }
  };
  const choose = () => {
    // The desktop's own open panel: a web file input does not open one there.
    if (!isTauriHost()) return inputRef.current?.click();
    void pickPdfFiles().then(scan, () => setNote('learn.scan.failed'));
  };
  const onInput = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = [...(event.target.files ?? [])].slice(0, SCAN_LIMITS.files);
    event.target.value = '';
    await scan(await Promise.all(picked.map(async (file) => ({ name: file.name, bytes: await file.arrayBuffer() }))));
  };
  const chosen = lines?.filter((line) => line.chosen) ?? [];

  return (
    <div className="wallet-find">
      <p className="tool-panel-note">{t('learn.scan.hint')}</p>
      <div className="tool-actions">
        <IconButton label={t('learn.scan.start')} icon={<Icon of={FileSearch} />} showLabel disabled={busy} onClick={choose} />
      </div>
      <input ref={inputRef} type="file" accept="application/pdf,.pdf" multiple hidden aria-hidden="true" tabIndex={-1} onChange={(event) => void onInput(event)} />
      {busy && (
        <p className="tool-panel-note" role="status">
          {t('learn.scan.busy')}
        </p>
      )}
      {lines && (
        <div className="ai-review">
          <p className="tool-panel-note">{t('learn.from.documents')}</p>
          <ul className="learn-card-list" aria-label={t('wallet.learn.list')}>
            {lines.map((line) => (
              <li key={line.id}>
                <label className="learn-card-row">
                  <input type="checkbox" checked={line.chosen} onChange={() => setLines((now) => now && now.map((one) => (one.id === line.id ? { ...one, chosen: !one.chosen } : one)))} />
                  <span className="learn-card-label" dir="auto">
                    {line.label}
                  </span>
                  <bdi className="learn-card-value" dir="auto">
                    {line.value}
                  </bdi>
                </label>
                <p className="learn-card-was">
                  {t('learn.scan.from', { file: line.file })}
                  {line.replaces ? ` · ${t('learn.replaces', { value: shown(line.target, line.replaces) })}` : ''}
                </p>
              </li>
            ))}
          </ul>
          <div className="tool-actions">
            <IconButton
              label={t('learn.save', { count: chosen.length })}
              icon={<Icon of={Check} />}
              showLabel
              variant="primary"
              disabled={chosen.length === 0}
              onClick={() =>
                void onSave(chosen).then((ok) => {
                  if (!ok) return;
                  setLines(null);
                  setNote('learn.saved');
                })
              }
            />
            <IconButton label={t('learn.notNow')} icon={<Icon of={X} />} showLabel onClick={() => setLines(null)} />
          </div>
        </div>
      )}
      {note && (
        <p className="tool-panel-note" role="status">
          {t(note)}
        </p>
      )}
    </div>
  );
}
