import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CoreClient } from '../core/client';
import { createRuntime, handleRequest, toCoreError } from '../core/handlers';
import type { CoreRequest, CoreResponse } from '../core/protocol';
import type { CoreModule } from '../core/types';
import { translate } from '../i18n/messages';
import type { TKey, TParams } from '../i18n/messages';
import { runBatch } from './run';
import type { FileState } from './run';
import { STEPS } from './steps';
import type { SequenceStep } from './steps';

/**
 * What a batch, or the quick window, makes of a file that asks for a password
 * is one of three things: it still asks, or it was refused, or the person is
 * told that it opens without one. Every step there is, on the real core (the
 * WASM build, `pnpm build:core`; skipped without it): a step that joins the
 * registry and forgets this fails here. Export forgot (row L10).
 */
const root = new URL('../../../../', import.meta.url).pathname;
const wasmDir = new URL('../core-wasm/', import.meta.url);
const haveCore = existsSync(new URL('warraq_core_bg.wasm', wasmDir));
const LOCKED = `${root}tests/corpus/arabic/generated/variant-encrypted-aes256.pdf`;
const NAME = 'contract.pdf';

/** The app's own client, with the core in this process where its worker would be. */
async function realClient(): Promise<CoreClient> {
  const module = (await import(/* @vite-ignore */ new URL('warraq_core.js', wasmDir).href)) as CoreModule & { default(options: object): Promise<unknown> };
  await module.default({ module_or_path: readFileSync(new URL('warraq_core_bg.wasm', wasmDir)) });
  const runtime = createRuntime(module, { kind: 'wasm', version: module.version() });
  const worker = {
    onmessage: null as ((event: { data: CoreResponse }) => void) | null,
    postMessage(request: CoreRequest) {
      let answer: CoreResponse;
      try {
        answer = { id: request.id, ok: true, result: handleRequest(runtime, request).result } as CoreResponse;
      } catch (error) {
        answer = { id: request.id, ok: false, error: toCoreError(error) };
      }
      queueMicrotask(() => this.onmessage?.({ data: answer }));
    },
    terminate: () => undefined,
  };
  return new CoreClient({ worker: worker as unknown as Worker });
}

/** What a step needs to have something to do; the rest take their own defaults. */
const OPTIONS: Record<string, object> = {
  deletePages: { pages: { which: 'list', list: '2' } },
  protect: { openPassword: 'new', ownerPassword: '', allowPrint: true, allowCopy: false, allowChange: false },
  export: { format: 'txt', dpi: 150 },
};

describe.runIf(haveCore)('what comes of a file that asks for a password', () => {
  const run = async (client: CoreClient, steps: SequenceStep[]): Promise<{ state: FileState; asks: boolean | null }> => {
    let state: FileState = { state: 'waiting' };
    let made: { bytes: ArrayBuffer; extension: string } | null = null;
    await runBatch({
      inputs: [{ key: 1, name: NAME, read: async () => new Uint8Array(readFileSync(LOCKED)).slice().buffer }],
      steps,
      password: 'warraq',
      context: {
        client,
        // PDFium only protects here: what it writes asks for the new password, and is not read again.
        pdfium: async () => ({ protect: async () => new Uint8Array(readFileSync(LOCKED)).slice().buffer }) as never,
        recognizer: async () => ({ recognize: async () => ({ words: [], angle: 0 }) }) as never,
        lang: 'en',
        t: (key: TKey, params?: TParams) => translate('en', key, params),
      },
      signal: new AbortController().signal,
      onState: (_key, now) => {
        state = now;
      },
      deliver: async (_input, doc) => {
        made = doc;
        return 'out';
      },
    });
    const file = made as { bytes: ArrayBuffer; extension: string } | null;
    if (!file || file.extension !== 'pdf') return { state, asks: file ? false : null };
    try {
      void (await client.open(file.bytes.slice(0))).free();
      return { state, asks: false };
    } catch {
      return { state, asks: true };
    }
  };
  const step = (id: string, key = 1): SequenceStep => ({ key, id, options: OPTIONS[id] ?? STEPS.find((one) => one.id === id)!.defaults() }) as SequenceStep;
  const told = (state: FileState) => state.state === 'done' && (state.leftOut ?? []).some((what) => what.key === 'batch.leftOut.password' && what.params?.name === NAME);

  // `unlock` is the person asking for exactly that; `ocr` needs Tesseract, and writes as `pageMarks` does.
  for (const id of STEPS.map((one) => one.id).filter((one) => one !== 'unlock' && one !== 'ocr')) {
    it(`${id}: it still asks, or it was refused, or it is said`, async () => {
      const { state, asks } = await run(await realClient(), [step(id)]);
      if (state.state === 'failed') return;
      expect(state.state).toBe('done');
      expect(asks === true || told(state), `asks for a password: ${asks}; ${JSON.stringify(state)}`).toBe(true);
      // And not said of a file that asks as it did.
      if (asks === true) expect(told(state)).toBe(false);
    });
  }

  it('is still said when the pages taken out are then exported', async () => {
    const { state } = await run(await realClient(), [step('extractPages'), step('export', 2)]);
    expect(told(state)).toBe(true);
  });

  it('is not said once the person had the password taken off', async () => {
    const { state } = await run(await realClient(), [step('unlock'), step('export', 2)]);
    expect(state.state).toBe('done');
    expect(told(state)).toBe(false);
  });
});
