import type { CoreClient } from '../core/client';
import { onlyLogged } from '../core/failures';
import { ingestFiles } from './ingest';
import type { IngestFile } from './ingest';
import { storedLedger } from './ledger';
import { coreLibrary } from './ops';
import { announceLibraryChanged } from './request';
import { isDevicePath } from './sources';
import { libraryStore } from './store';

/**
 * A file the Library knows was saved with something taken out of it for good
 * (Redact). Its words, and the picture of its first page, stayed in the index
 * until its folder was read again, which is when the person asks for it: the
 * Library, and Ask about my files, went on finding what was redacted
 * (2027-01-01). Here it is read again as it was saved, at once.
 *
 * Only files known by their path on this computer. In a browser a save is a
 * download: the file the Library read is still there, as it was.
 */

/** The Library while it is open: it holds the index, and writes it back whole. */
let open: ((file: IngestFile) => Promise<void>) | null = null;
let inTurn: Promise<unknown> = Promise.resolve();
const goOn = () => undefined;

/** The open Library reads such a file itself; the answer takes that back. */
export function whileLibraryIsOpen(read: (file: IngestFile) => Promise<void>): () => void {
  open = read;
  return () => {
    if (open === read) open = null;
  };
}

/** Once nothing is being read here: the Library waits for it before it takes the index. */
export const libraryAtRest = (): Promise<unknown> => inTurn;

/** One path, whatever its letters' case (Windows, and a Mac's usual disk) and its slashes. */
const plain = (path: string) => path.normalize('NFC').replace(/\\/g, '/').toLowerCase();

export function rereadInLibrary(client: Pick<CoreClient, 'open' | 'callStatic'>, path: string, bytes: ArrayBuffer): Promise<void> {
  const done = inTurn.then(() => reread(client, path, bytes));
  // One that failed is its caller's to say; the next goes on.
  inTurn = done.then(goOn, goOn);
  return done;
}

async function reread(client: Pick<CoreClient, 'open' | 'callStatic'>, path: string, bytes: ArrayBuffer): Promise<void> {
  const store = libraryStore();
  const { files } = await store.readMeta();
  const key = Object.keys(files).find((one) => isDevicePath(one) && plain(one) === plain(path));
  if (key === undefined) return;
  const file: IngestFile = { key, name: files[key]!.name, size: bytes.byteLength, modified: Date.now(), read: () => Promise.resolve(bytes.slice(0)) };
  if (open) return open(file);
  const kept = await store.readIndex();
  if (!kept || kept.byteLength === 0) return;
  const library = coreLibrary(client);
  const { handle } = await library.open(kept);
  try {
    const ledger = storedLedger();
    // A scan's words are read again when its folder is: here they only go.
    const { added, files: read } = await ingestFiles({ handle, files: [file], client, ledger, recognize: false });
    if (added === 0) await library.forget(handle, [key]);
    await store.writeIndex((await library.save(handle)).data);
    const picture = read[0]?.thumbnail;
    if (added > 0 && picture) await store.writeThumbs(new Map([[key, picture]]));
    else await store.forgetThumbs([key]);
    // Not the file system's own date, and a scan not read whole: next time it is read.
    ledger.forget([key]);
  } finally {
    await library.close(handle).catch(onlyLogged('closing the Library’s index'));
  }
  announceLibraryChanged();
}
