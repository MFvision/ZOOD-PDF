import type { CoreClient } from '../core/client';
import { onlyLogged, orReport } from '../core/failures';
import { readLibraryFile } from '../core/host-tauri';
import { onOtherWindows, oneWindowAtATime, tellOtherWindows } from '../core/windows';
import { ingestFiles } from './ingest';
import type { IngestFile } from './ingest';
import { storedLedger } from './ledger';
import { coreLibrary } from './ops';
import { announceLibraryChanged } from './request';
import { isDevicePath } from './sources';
import { libraryStore } from './store';
import type { LibraryStore } from './store';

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
interface OpenLibrary {
  /** Lets go of what is written in a file, at once. */
  forget(key: string): Promise<unknown>;
  read(file: IngestFile): Promise<void>;
}
let open: OpenLibrary | null = null;
let inTurn: Promise<unknown> = Promise.resolve();
const goOn = () => undefined;

/**
 * Files saved like that in another window since this one's Library took the
 * index, and not read here yet. It holds their words, and writes the index
 * back whole: they are taken out before it does (`owedKeys`).
 */
const owed = new Set<string>();

/** The open Library reads such a file itself; the answer takes that back. */
export function whileLibraryIsOpen(library: OpenLibrary): () => void {
  open = library;
  // Told of while the index was being opened.
  for (const path of owed) void readHere(path);
  return () => {
    if (open === library) open = null;
  };
}

/** Once nothing is being read here: the Library waits for it before it takes the index. */
export async function libraryAtRest(): Promise<void> {
  await inTurn;
  owed.clear();
}

/** The keys of `files` whose words the Library must let go of before it writes the index. */
export const owedKeys = (files: Record<string, unknown>): string[] => [...owed].flatMap((path) => keyOf(files, path) ?? []);

onOtherWindows((news) => {
  if (news.what !== 'takenOut') return;
  owed.add(news.path);
  void readHere(news.path);
});

/** A file another window saved, read into the Library open in this one. */
async function readHere(path: string): Promise<void> {
  const into = open;
  if (!into) return;
  await orReport('takenOut', async () => {
    const { files } = await libraryStore().readMeta();
    const key = keyOf(files, path);
    if (key !== undefined) await into.forget(key);
    owed.delete(path);
    if (key !== undefined) {
      const bytes = await readLibraryFile(key);
      await into.read({ key, name: files[key]!.name, size: bytes.byteLength, modified: Date.now(), read: () => Promise.resolve(bytes) });
    }
  }, { again: true });
}

/** One path, whatever its letters' case (Windows, and a Mac's usual disk) and its slashes. */
const plain = (path: string) => path.normalize('NFC').replace(/\\/g, '/').toLowerCase();

const keyOf = (files: Record<string, unknown>, path: string): string | undefined => Object.keys(files).find((one) => isDevicePath(one) && plain(one) === plain(path));

export function rereadInLibrary(client: Pick<CoreClient, 'open' | 'callStatic'>, path: string, bytes: ArrayBuffer): Promise<void> {
  tellOtherWindows({ what: 'takenOut', path });
  const done = inTurn.then(() => reread(client, path, bytes));
  // One that failed is its caller's to say; the next goes on.
  inTurn = done.then(goOn, goOn);
  return done;
}

async function reread(client: Pick<CoreClient, 'open' | 'callStatic'>, path: string, bytes: ArrayBuffer): Promise<void> {
  const store = libraryStore();
  const { files } = await store.readMeta();
  const key = keyOf(files, path);
  if (key === undefined) return;
  const file: IngestFile = { key, name: files[key]!.name, size: bytes.byteLength, modified: Date.now(), read: () => Promise.resolve(bytes.slice(0)) };
  if (open) {
    await open.forget(key);
    return open.read(file);
  }
  await oneWindowAtATime('library', () => readClosed(client, store, file));
  // One that took the index while it was being written has it from before.
  tellOtherWindows({ what: 'takenOut', path });
  announceLibraryChanged();
}

/** Into the index as it is kept, while no Library is open here. */
async function readClosed(client: Pick<CoreClient, 'open' | 'callStatic'>, store: LibraryStore, file: IngestFile): Promise<void> {
  const { key } = file;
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
}
