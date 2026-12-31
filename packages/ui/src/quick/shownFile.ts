import { useEffect, useState } from 'react';
import { friendlyError } from '../batch/friendlyError';
import type { CoreClient, RemoteDocument } from '../core/client';
import { onlyLogged } from '../core/failures';
import { openFailureOf, readBatchFile, uiLog } from '../core/host-tauri';
import type { OpenFailure } from '../core/host-tauri';
import type { TKey } from '../i18n/messages';

/** The file whose pages the window shows: its document, or why there is none, in words. */
export type ShownFile =
  | { is: 'opening' }
  /** `wrong` counts the passwords that did not open it, so that each is said. */
  | { is: 'locked'; wrong: number }
  | { is: 'failed'; key: TKey }
  | { is: 'ready'; doc: RemoteDocument };

const OPENING: ShownFile = { is: 'opening' };

const UNREAD: Record<OpenFailure, TKey> = { gone: 'batch.error.missing', tooBig: 'batch.error.tooBig', unread: 'batch.error.read' };

async function open(client: CoreClient, path: string, password: string): Promise<ShownFile> {
  let bytes: ArrayBuffer;
  try {
    bytes = await readBatchFile(path);
  } catch (error) {
    uiLog(`quick pages: not read ${String((error as Error)?.message ?? error).slice(0, 300)}`);
    return { is: 'failed', key: UNREAD[openFailureOf(error)] };
  }
  try {
    return { is: 'ready', doc: await client.open(bytes, password || undefined) };
  } catch (error) {
    if (/^E_PASSWORD/.test(String((error as { code?: string } | null)?.code))) return { is: 'locked', wrong: password ? 1 : 0 };
    return { is: 'failed', key: friendlyError(error, 'read', 'quick pages') };
  }
}

/** While a password is being typed: once the typing rests, not at every letter. */
const TYPING_MS = 400;

/**
 * Opens the file at `path` (null for none) to show its pages. `attempt` is a
 * number that changes to try again with the same password. `typing` is for a
 * password that arrives letter by letter. Once `needed` is false the engine
 * lets the document go (the work opens its own, and a large file is not
 * held twice), while what was learnt of it stays.
 */
export function useShownFile(client: CoreClient, path: string | null, password: string, { attempt, typing, needed }: { attempt: number; typing: boolean; needed: boolean }): ShownFile {
  const [found, setFound] = useState<{ path: string; file: ShownFile } | null>(null);

  useEffect(() => {
    if (!path) return;
    let left = false;
    let doc: RemoteDocument | null = null;
    const close = (one: RemoteDocument) => void one.free().catch(onlyLogged('closing the file whose pages were shown'));
    const timer = window.setTimeout(
      () =>
        void open(client, path, password).then((file) => {
          if (file.is === 'ready') {
            if (left) return close(file.doc);
            doc = file.doc;
          }
          if (left) return;
          setFound((was) => ({ path, file: file.is === 'locked' && was?.path === path && was.file.is === 'locked' ? { ...file, wrong: was.file.wrong + 1 } : file }));
        }),
      typing && password ? TYPING_MS : 0,
    );
    return () => {
      left = true;
      window.clearTimeout(timer);
      if (doc) close(doc);
      // A closed document is never handed out again. A question about a password stays while its answer is tried.
      setFound((was) => (was?.path === path && was.file.is === 'locked' ? was : null));
    };
  }, [client, path, password, attempt, typing]);

  const file = found && found.path === path ? found.file : OPENING;
  useEffect(() => {
    if (!needed && file.is === 'ready') void file.doc.free().catch(onlyLogged('closing the file whose pages were shown'));
  }, [needed, file]);
  return file;
}
