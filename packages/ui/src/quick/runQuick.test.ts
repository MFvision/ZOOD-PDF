import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileState } from '../batch/run';
import { createPdf } from '../create/createPdf';
import type { CreateReport } from '../create/createPdf';
import { findQuickTool } from './plan';
import { runQuick } from './runQuick';

vi.mock('../core/host-tauri', () => ({
  pickFolder: async () => null,
  readBatchFile: async () => new ArrayBuffer(1),
  writeBatchResult: async (_: Uint8Array, name: string) => `/made/${name}`,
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
