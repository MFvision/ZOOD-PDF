import type { CoreClient } from '../core/client';
import { readOpenRequest, uiLog, writeCheckFile } from '../core/host-tauri';

/** What the check needs of the app: the same services a tool's panel uses. */
export interface OpenSaveServices {
  client: Pick<CoreClient, 'open'>;
  documentPassword: string | undefined;
  /** The open document's bytes as they are now. */
  currentFileBytes: () => Promise<ArrayBuffer | null>;
  /** Puts a changed file in place of the open one, as every tool does. */
  replaceCurrentFile: (bytes: ArrayBuffer) => Promise<void>;
  /** The bytes Save would write. */
  bytesForSave: () => Promise<Uint8Array<ArrayBuffer> | null>;
  /** Opens a file on disk in front, as one opened from outside is. */
  openSaved: (path: string, bytes: ArrayBuffer) => Promise<boolean>;
}

const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

/** A page's shape, rounded: what a quarter turn swaps. */
const shape = (size: readonly [width: number, height: number]) => `${Math.round(size[0])}x${Math.round(size[1])}`;

/**
 * Open, change, save and open again inside the installed desktop app, checked
 * without a person at the screen (as `ocr/selfCheck.ts` checks recognition):
 * with `WARRAQ_DEBUG=1 WARRAQ_SELFCHECK=open-save:<new file>` and a PDF named
 * on the command line, the host lets that one new file be written
 * (`debug_selfcheck`), and once the PDF is open here its first page is turned
 * a quarter by the engine, the app's own save bytes are written through the
 * host's `save_file`, read back through `read_file_bytes`, opened by the
 * engine to see the turn and the page count are in the file on disk, and
 * opened in front. The save panel is the one part left out: nobody is there
 * to press its button. Every step goes to the host's log, and the last line
 * is `selfcheck open-save: passed` or `selfcheck open-save: failed <why>`,
 * which is what `scripts/ci/open-check.ps1` and `open-check.sh` look for.
 */
export async function runOpenSaveCheck(target: string, services: OpenSaveServices): Promise<void> {
  const say = (words: string) => uiLog(`selfcheck open-save: ${words}`);
  say(`start, saving to ${baseName(target)}`);
  try {
    const opened = await services.currentFileBytes();
    if (!opened) throw new Error('no open file');
    // The edit: page 1 turned a quarter, by the engine every tool uses.
    const doc = await services.client.open(opened.slice(0), services.documentPassword);
    let pages = 0;
    let before = '';
    let edited: ArrayBuffer;
    try {
      pages = await doc.page_count();
      before = shape(await doc.page_size(0));
      await doc.call('pages.rotate', { pages: [0], quarterTurns: 1 });
      edited = new Uint8Array(await doc.save()).slice().buffer;
    } finally {
      void doc.free();
    }
    say(`opened ${pages} pages, page 1 is ${before}; turned`);
    await services.replaceCurrentFile(edited);
    const bytes = await services.bytesForSave();
    if (!bytes) throw new Error('nothing to save');
    await writeCheckFile(target, bytes);
    say(`saved ${bytes.byteLength} bytes`);
    // What is on the disk now, not what was sent.
    const back = (await readOpenRequest({ path: target, name: baseName(target), tool: null })).bytes;
    if (back.byteLength !== bytes.byteLength) throw new Error(`wrote ${bytes.byteLength} bytes, the file holds ${back.byteLength}`);
    const saved = await services.client.open(back.slice(0), services.documentPassword);
    let after = '';
    let pagesAfter = 0;
    try {
      pagesAfter = await saved.page_count();
      after = shape(await saved.page_size(0));
    } finally {
      void saved.free();
    }
    const turned = before.split('x').reverse().join('x');
    if (pagesAfter !== pages) throw new Error(`${pages} pages were saved, the file holds ${pagesAfter}`);
    if (after !== turned) throw new Error(`page 1 was saved turned (${turned}), the file holds ${after}`);
    say(`read back ${pagesAfter} pages, page 1 is ${after}`);
    if (!(await services.openSaved(target, back))) throw new Error('the saved file did not open');
    say('passed');
  } catch (error) {
    say(`failed ${String((error as Error)?.message ?? error)}`);
  }
}
