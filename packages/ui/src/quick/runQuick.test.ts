import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileState } from '../batch/run';
import { createPdf } from '../create/createPdf';
import type { CreateReport } from '../create/createPdf';
import { findQuickTool } from './plan';
import { runQuick } from './runQuick';

vi.mock('../core/host-tauri', () => ({
  pickFolder: async () => null,
  // A file's bytes are its path, for the engine's stand-in to know it by.
  readBatchFile: async (path: string) => new TextEncoder().encode(path).buffer,
  writeBatchResult: async (_: Uint8Array, name: string) => `/made/${name}`,
  openFailureOf: () => 'unread',
  uiLog: () => undefined,
}));
vi.mock('../create/environment', () => ({ appCreateEnvironment: () => ({}) }));
vi.mock('../create/createPdf', () => ({ DEFAULT_CREATE_OPTIONS: {}, createPdf: vi.fn() }));

const WHOLE: CreateReport = { pages: 1, missingGlyphs: 0, picturesLeftOut: 0, formulasLeftOut: 0, commentsLeftOut: 0, embeddedLeftOut: 0, truncated: false, unreadable: [], tooLarge: [], cutShort: [] };

/** Convert to PDF on `paths`, with what making the PDF reports; each file's last state. */
async function convert(paths: string[], onePdf: boolean, report: (names: string[]) => Partial<CreateReport>): Promise<FileState[]> {
  vi.mocked(createPdf).mockImplementation(async (sources) => ({ bytes: new ArrayBuffer(1), name: '', report: { ...WHOLE, ...report(sources.map((s) => s.name)) } }));
  const states: FileState[] = [];
  await runQuick({
    tool: findQuickTool('topdf')!,
    files: paths.map((path) => ({ name: path.split('/').pop()!, path, size: 1 })),
    options: {},
    onePdf,
    client: {} as never,
    lang: 'en',
    t: (key) => key,
    signal: new AbortController().signal,
    onState: (key, state) => (states[key] = state),
    onOutput: () => undefined,
  });
  return states;
}

describe('the quick tools, Convert to PDF', () => {
  beforeEach(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined }));

  it('does not call a file done that is not in the PDF', async () => {
    const states = await convert(['/a.png', '/b.png', '/c.html'], true, () => ({ unreadable: ['b.png'], tooLarge: ['c.html'] }));
    expect(states.map((s) => s.state)).toEqual(['done', 'failed', 'failed']);
  });

  it('knows which of two files of one name was left out', async () => {
    const states = await convert(['/x/a.png', '/y/a.png'], true, (names) => ({ unreadable: [names[1]!] }));
    expect(states.map((s) => s.state)).toEqual(['done', 'failed']);
  });

  it('says every thing the PDF went without, and of which file when several were made', async () => {
    const lost = () => ({ formulasLeftOut: 1, commentsLeftOut: 2, embeddedLeftOut: 3, missingGlyphs: 4 });
    const keys = ['create.formulasLeftOut', 'create.embeddedLeftOut', 'create.commentsLeftOut', 'create.missingGlyphs'];
    expect((await convert(['/a.docx'], false, lost))[0]).toMatchObject({ leftOut: keys.map((key) => ({ key })) });
    const [, second] = await convert(['/a.docx', '/b.docx'], false, (names) => (names[0] === 'b.docx' ? lost() : {}));
    expect(second).toMatchObject({ leftOut: keys.map((key) => ({ key, of: 'b.docx' })) });
  });

  it('says so when a file was cut short or lost pictures, formulas, comments or embedded files', async () => {
    expect((await convert(['/a.csv'], false, () => ({ truncated: true })))[0]).toMatchObject({ state: 'done', leftOut: [{ key: 'create.truncated', pages: true }] });
    expect((await convert(['/a.html'], false, () => ({ picturesLeftOut: 2 })))[0]).toMatchObject({ state: 'done', leftOut: [{ key: 'create.picturesLeftOut', params: { count: 2 } }] });
    for (const [what, key] of [
      ['missingGlyphs', 'create.missingGlyphs'],
      ['formulasLeftOut', 'create.formulasLeftOut'],
      ['commentsLeftOut', 'create.commentsLeftOut'],
      ['embeddedLeftOut', 'create.embeddedLeftOut'],
    ] as const) {
      expect((await convert(['/a.docx'], false, () => ({ [what]: 4 })))[0]).toMatchObject({ state: 'done', leftOut: [{ key, params: { count: 4 } }] });
    }
    expect((await convert(['/a.csv'], false, () => ({})))[0]).toEqual({ state: 'done', output: 'a.pdf' });
  });

  it('says which scan has pages missing, on that scan', async () => {
    const states = await convert(['/x/a.tif', '/y/a.tif'], true, (names) => ({ cutShort: [names[1]!] }));
    expect(states[0]).toEqual({ state: 'done', output: expect.any(String) as string });
    expect(states[1]).toMatchObject({ state: 'done', leftOut: [{ key: 'create.cutShort', params: { names: 'a.tif' }, pages: true }] });
  });
});

describe('the quick tools, Combine', () => {
  beforeEach(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined }));

  /** Files that do not just open: with a password, or not at all. */
  const OPENS: Record<string, string | null> = { '/locked.pdf': 'warraq', '/other.pdf': 'another', '/broken.pdf': null, '/limited.pdf': 'owner' };
  const refuse = (path: string, password?: string | null) => {
    const wants = OPENS[path];
    if (wants === null) throw new Error('E_PARSE: trailer not found');
    // Opens for everybody, and refuses a password that is not its owner's.
    if (path === '/limited.pdf' && !password) return;
    if (wants !== undefined && wants !== password) throw new Error('E_PASSWORD: the document is encrypted and the password is missing or wrong');
  };
  const pathOf = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

  /** Combines `paths`; each file's last state, and what is open still. */
  async function combine(paths: string[], password?: string, also?: Error): Promise<FileState[]> {
    const states: FileState[] = [];
    let open = 0;
    await runQuick({
      tool: findQuickTool('combine')!,
      files: paths.map((path) => ({ name: path.slice(1), path, size: 1 })),
      options: {},
      password,
      client: {
        open: async (bytes: ArrayBuffer, given?: string) => {
          refuse(pathOf(bytes), given);
          open += 1;
          return { free: async () => void (open -= 1) };
        },
        callStatic: async (_: string, { passwords }: { passwords: (string | null)[] }, blobs: ArrayBuffer[]) => {
          blobs.forEach((bytes, at) => refuse(pathOf(bytes), passwords[at]));
          if (also) throw also;
          return { result: { pageCount: 1 }, blobs: [new ArrayBuffer(1)] };
        },
      } as never,
      lang: 'en',
      t: (key) => key,
      signal: new AbortController().signal,
      onState: (key, state) => (states[key] = state),
      onOutput: () => undefined,
    });
    expect(open).toBe(0);
    return states;
  }

  it('calls only the file that asks for a password protected', async () => {
    expect(await combine(['/plain.pdf', '/locked.pdf'])).toEqual([{ state: 'waiting' }, { state: 'failed', step: null, key: 'batch.error.needsPassword' }]);
    expect(await combine(['/locked.pdf', '/plain.pdf', '/plain.pdf'])).toMatchObject([{ key: 'batch.error.needsPassword' }, { state: 'waiting' }, { state: 'waiting' }]);
  });

  it('says of which file a password is the wrong one', async () => {
    expect(await combine(['/plain.pdf', '/locked.pdf'], 'guess')).toMatchObject([{ state: 'waiting' }, { state: 'failed', key: 'batch.error.wrongPassword' }]);
    expect(await combine(['/other.pdf', '/plain.pdf', '/locked.pdf'], 'warraq')).toMatchObject([{ key: 'batch.error.wrongPassword' }, { state: 'waiting' }, { state: 'waiting' }]);
  });

  it('gives no password to a file that opens without one', async () => {
    const states = await combine(['/limited.pdf', '/plain.pdf', '/locked.pdf'], 'warraq');
    expect(states.map((state) => state.state)).toEqual(['done', 'done', 'done']);
    expect(states.map((state) => state.state === 'done' && state.leftOut?.map((what) => what.params?.name))).toEqual([undefined, undefined, ['locked.pdf']]);
  });

  it('calls only the file that is no PDF so, and says why the others were not combined', async () => {
    const another = { state: 'failed', step: null, key: 'quick.combine.another' };
    expect(await combine(['/plain.pdf', '/broken.pdf', '/plain.pdf'])).toMatchObject([another, { state: 'failed', key: 'batch.error.notPdf' }, another]);
    // No password mends that one: none is asked for.
    expect(await combine(['/locked.pdf', '/broken.pdf'])).toMatchObject([{ key: 'quick.combine.another' }, { key: 'batch.error.notPdf' }]);
  });

  it('says what went wrong of them all where each of them opens', async () => {
    expect(await combine(['/plain.pdf', '/locked.pdf'], 'warraq', new Error('E_TOO_BIG: more than 20000 pages'))).toMatchObject([{ key: 'batch.error.tooBig' }, { key: 'batch.error.tooBig' }]);
  });

  it('hands on none of the engine\'s own words', async () => {
    const all = [await combine(['/plain.pdf', '/locked.pdf', '/broken.pdf']), await combine(['/locked.pdf']), await combine(['/plain.pdf'], undefined, new Error('E_COMBINE: nothing came back'))];
    expect(JSON.stringify(all)).not.toMatch(/E_[A-Z]/);
  });
});
