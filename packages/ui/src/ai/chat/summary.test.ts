import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../i18n/en.json';
import ar from '../../i18n/ar.json';
import type { Prompt } from '../providers';
import { deviceFailureNote } from '../device/failure';
import type { DeviceEngine, GenerateOptions, Generated } from '../device/engine';
import type { DeviceModel } from '../device/models';
import { analyzeDocument, answerTurn } from './answer';
import type { DocumentText } from './answer';
import { failureNote } from './ChatView';
import { memoryKept } from './kept';
import { answerIn } from './prompts';
import { garbled, hasWords, readable, unreadPages } from './readable';
import { deviceRunner, STOP_GRACE_MS, untilStopped } from './runner';
import type { Runner } from './runner';
import { ask, chatIdOf, conversationOf, keepTabChats, resetChats, stop, TAB_CHAT } from './store';
import type { AssistantTurn, Env } from './store';

/**
 * "Summarize this document": the parts of it that are rules, not a model's
 * wording. What is not text is not summarized (and the answer says which
 * pages those were); a summary belongs to its tab; Stop always lets the
 * chat go; a failure of the model on this device is said in words that tell
 * the person what to do, in both languages.
 */

/** The text layer of a law set in an old Arabic font with no Unicode table, as the core reads it (tests/corpus, G_wipo_saudi_copyright_law…). */
const LEGACY = 'n=�R*« ‚uIŠ W¹ULŠ ÂUE½\na¹—UðË © ¥±Ø Â ® r?�— wJK*« ÂuÝd*UÐ —œUB�«\n‡¼ ±´²´Ø·Ø² o�«u*« ¡UŁö¦�« Âu¹ w� —œUB�« ©±¥¥® r?�— ¡«—“u�« fK−� —«d?�Ë';
const ARABIC = 'يهدف هذا النظام إلى حماية حقوق المؤلف في المصنفات الأدبية والفنية والعلمية، ويحدد مدة الحماية وأحكام الترخيص.';
const ENGLISH = 'This agreement sets the fee at 40 riyals, due on the first day of May, and names the two parties to it.';
const FRENCH = 'Le présent règlement précise les modalités de dépôt, la durée de protection des œuvres et les règles générales à connaître.';

const doc = (texts: string[]): DocumentText => ({
  pageCount: texts.length,
  pages: texts.map((text, index) => ({ page: index + 1, text })),
  characters: texts.reduce((sum, text) => sum + text.length, 0),
});

function recorder(reply: (prompt: Prompt) => string = () => 'A SUMMARY [p. 1]', budget = 8000): Runner & { asked: Prompt[] } {
  const asked: Prompt[] = [];
  return {
    asked,
    settings: { provider: 'device', model: 'test', runtime: 'test' },
    key: 'device:test',
    destination: 'this device',
    budget,
    turnBudget: budget,
    echoBudget: Math.floor(budget / 4),
    run: async (prompt, options) => {
      asked.push(prompt);
      const text = reply(prompt);
      options.onText?.(text, false);
      return { ok: true, answer: { text, cutOff: false } };
    },
  };
}

const client = { callStatic: async <T>() => ({ result: { handle: 1, hits: [] } as T, blobs: [] as ArrayBuffer[] }) };
const options = () => ({ client, kept: memoryKept(), signal: new AbortController().signal });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('what is text, and what only looks like it', () => {
  it('Arabic, English and accented French are text', () => {
    for (const text of [ARABIC, ENGLISH, FRENCH, `${ARABIC}\n${ENGLISH}`]) {
      expect(readable(text), text).toBe(true);
      expect(garbled(text), text).toBe(false);
    }
  });

  it('a page with only its number, a date or a stamp of digits has no words', () => {
    for (const text of ['', '   \n ', '12', '— 3 —', '٤٥', '2024/05/01  0012345']) {
      expect(hasWords(text), JSON.stringify(text)).toBe(false);
      expect(readable(text)).toBe(false);
    }
  });

  it('a text layer in an old font encoding is garbled: marks, not words', () => {
    expect(garbled(LEGACY)).toBe(true);
    expect(readable(LEGACY)).toBe(false);
    // A few odd marks in a real text — a quotation, a symbol font's bullet — do not make it garbled.
    expect(garbled(`${ENGLISH} «quoted» § ± ©`)).toBe(false);
  });

  it('names the pages a model is given nothing of', () => {
    expect(unreadPages(doc([ENGLISH, '', '7', ARABIC]).pages)).toEqual({ pages: [2, 3], garbled: false });
    expect(unreadPages(doc([ENGLISH, LEGACY]).pages)).toEqual({ pages: [2], garbled: true });
    expect(unreadPages(doc([ENGLISH, ARABIC]).pages)).toEqual({ pages: [], garbled: false });
  });
});

describe('a summary is never made of nothing', () => {
  it('a scan whose only text is page numbers: nothing is asked of the model, and it is said to have no text', async () => {
    const runner = recorder(() => 'an invented summary');
    const scan = doc(['1', '2', '3']);
    expect(await answerTurn(scan, { kind: 'overview', text: 'Summarize this document.' }, [], runner, options())).toEqual({ ok: false, noText: 'document' });
    expect(await analyzeDocument(scan, runner, options())).toEqual({ ok: false, noText: 'document' });
    expect(runner.asked).toHaveLength(0);
  });

  it('a file whose text layer is garbled: nothing is asked, and it is said to be unreadable — not "scanned"', async () => {
    const runner = recorder(() => 'an invented summary');
    const law = doc([LEGACY, LEGACY]);
    expect(await answerTurn(law, { kind: 'overview', text: 'لخّص هذا المستند.' }, [], runner, options())).toEqual({ ok: false, noText: 'garbled' });
    expect(await answerTurn(law, { kind: 'question', text: 'What is the fee?' }, [], runner, options())).toEqual({ ok: false, noText: 'garbled' });
    expect(await answerTurn(law, { kind: 'translate', text: 'Translate this page.', page: 1 }, [], runner, options())).toEqual({ ok: false, noText: 'garbled' });
    // One garbled page among readable ones: its translation is refused, the page said to have no text.
    expect(await answerTurn(doc([ENGLISH, LEGACY]), { kind: 'translate', text: 'Translate this page.', page: 2 }, [], runner, options())).toEqual({ ok: false, noText: 'page' });
    expect(runner.asked).toHaveLength(0);
  });

  it('a document that is partly scanned: the readable pages alone reach the model, garbled ones never do', async () => {
    const runner = recorder();
    const mixed = doc([ENGLISH, '', LEGACY, ARABIC, '4']);
    const turned = await answerTurn(mixed, { kind: 'overview', text: 'Summarize this document.' }, [], runner, options());
    expect(turned.ok).toBe(true);
    expect(runner.asked).toHaveLength(1);
    const sent = runner.asked[0]!.user;
    expect(sent).toContain(ENGLISH);
    expect(sent).toContain(ARABIC);
    expect(sent).not.toContain('wJK*«');
    expect([...sent.matchAll(/<page number="(\d+)">/g)].map((match) => Number(match[1]))).toEqual([1, 4]);
  });

  it('a long document that is partly garbled: its analysis reads every readable page and none of the others', async () => {
    const filler = (page: number) => Array.from({ length: 12 }, (_, line) => `Page ${page} line ${line + 1} speaks of ordinary matters at some length.`).join('\n');
    const texts = Array.from({ length: 30 }, (_, index) => (index % 5 === 4 ? LEGACY : filler(index + 1)));
    const runner = recorder((prompt) => (prompt.user.includes('<summaries>') ? '- combined' : '- notes'), 3000);
    const turned = await answerTurn(doc(texts), { kind: 'overview', text: 'Summarize this document.' }, [], runner, options());
    expect(turned.ok && turned.basis.kind).toBe('analysis');
    const read = new Set(runner.asked.flatMap((prompt) => [...prompt.user.matchAll(/<page number="(\d+)">/g)].map((match) => Number(match[1]))));
    expect([...read].sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, index) => index + 1).filter((page) => page % 5 !== 0));
    for (const prompt of runner.asked) expect(prompt.user).not.toContain('wJK*«');
  });
});

describe('the conversation says what its answer does not cover', () => {
  beforeEach(() => resetChats());

  const services = (pages: string[]): Env['services'] => ({
    pendingRedactions: 0,
    documentPassword: undefined,
    currentFileBytes: async () => new ArrayBuffer(8),
    client: {
      open: async () => ({ pageCount: pages.length, extract_text: async (page: number) => pages[page] ?? '', free: async () => undefined }),
      callStatic: async () => ({ result: { handle: 1, hits: [] }, blobs: [] }),
    } as unknown as Env['services']['client'],
  });
  const env = (use: Runner, pages: string[]): Env => ({ services: services(pages), kept: memoryKept(), makeRunner: async () => use });
  const answerOf = (id: number) => conversationOf(id).turns.find((turn): turn is AssistantTurn => turn.role === 'assistant')!;

  it('a summary of a partly scanned document names the pages that were not read', async () => {
    await ask(7, { kind: 'overview', text: 'Summarize this document.' }, env(recorder(), [ENGLISH, '', ARABIC, '3', LEGACY]));
    const answer = answerOf(7);
    expect(answer.status).toBe('done');
    expect(answer.unread).toEqual({ pages: [2, 4, 5], garbled: true });
    expect(answer.pageCount).toBe(5);
  });

  it('a summary of a document that was all read says nothing of the kind', async () => {
    await ask(7, { kind: 'overview', text: 'Summarize this document.' }, env(recorder(), [ENGLISH, ARABIC]));
    expect(answerOf(7).unread).toBeNull();
  });

  it('a garbled document is answered with no words of a model, and what is known of it says so', async () => {
    const runner = recorder(() => 'an invented summary');
    await ask(7, { kind: 'overview', text: 'Summarize this document.' }, env(runner, [LEGACY, LEGACY]));
    expect(answerOf(7)).toMatchObject({ status: 'noText', noText: 'garbled', text: '' });
    expect(conversationOf(7).known).toMatchObject({ noText: true, garbled: true });
    expect(runner.asked).toHaveLength(0);
  });
});

describe('a summary belongs to its tab', () => {
  beforeEach(() => resetChats());

  it('the chat is named by the tab, so a new handle on the same file (the tab shown again, Edit text) finds the same chat', () => {
    expect(chatIdOf(41, 2)).toBe(chatIdOf(97, 2));
    expect(chatIdOf(41, 2)).not.toBe(chatIdOf(41, 3));
    expect(chatIdOf(null, 2)).toBeNull();
    // Without tabs, the handle; and a tab's id is never a handle's, the Library's or the general chat's.
    expect(chatIdOf(41, null)).toBe(41);
    expect(chatIdOf(1, 1)).toBeGreaterThanOrEqual(TAB_CHAT);
  });

  it('work for a tab that was closed is stopped and its chat let go; the other tabs keep theirs', async () => {
    const slow = (name: string): Runner & { stopped: boolean } => {
      const made = {
        ...recorder(),
        stopped: false,
        run: (_prompt: Prompt, run: { signal: AbortSignal }) =>
          new Promise<{ ok: false; failure: { kind: 'cancelled' } }>((resolve) => {
            run.signal.addEventListener('abort', () => {
              made.stopped = true;
              resolve({ ok: false, failure: { kind: 'cancelled' } });
            });
          }),
      };
      void name;
      return made as unknown as Runner & { stopped: boolean };
    };
    const first = slow('first');
    const second = slow('second');
    const services: Env['services'] = {
      pendingRedactions: 0,
      documentPassword: undefined,
      currentFileBytes: async () => new ArrayBuffer(8),
      client: {
        open: async () => ({ pageCount: 1, extract_text: async () => ENGLISH, free: async () => undefined }),
        callStatic: async () => ({ result: { handle: 1, hits: [] }, blobs: [] }),
      } as unknown as Env['services']['client'],
    };
    const a = chatIdOf(1, 1)!;
    const b = chatIdOf(2, 2)!;
    void ask(a, { kind: 'overview', text: 'Summarize.' }, { services, kept: memoryKept(), makeRunner: async () => first });
    void ask(b, { kind: 'overview', text: 'Summarize.' }, { services, kept: memoryKept(), makeRunner: async () => second });
    for (let tries = 0; tries < 50; tries += 1) await settle();
    expect(conversationOf(a).busy && conversationOf(b).busy).toBe(true);
    keepTabChats([2]);
    for (let tries = 0; tries < 50; tries += 1) await settle();
    expect(first.stopped).toBe(true);
    expect(second.stopped).toBe(false);
    expect(conversationOf(b).busy).toBe(true);
    expect(conversationOf(a).busy).toBe(false);
    stop(b);
  });
});

describe('Stop always lets the chat go', () => {
  const model = { id: 'test', name: 'Test', bytes: 1 } as unknown as DeviceModel;
  const engineOf = (generate: (options: GenerateOptions) => Promise<Generated>): DeviceEngine => ({
    model,
    runtime: async () => 'test',
    memoryGiB: async () => 8,
    status: async () => ({ kind: 'ready', bytes: 1 }),
    download: async () => undefined,
    remove: async () => undefined,
    generate: (_messages, options) => generate(options),
  });
  const prompt: Prompt = { system: 'rules', user: 'request' };

  it('an engine that does not answer its stop keeps the chat only for a moment, and what was written is kept', async () => {
    vi.useFakeTimers();
    try {
      // Writes two words, then never ends — and ignores the signal.
      const runner = await deviceRunner(
        engineOf((options) => {
          options.onToken('Two ');
          options.onToken('words');
          return new Promise<Generated>(() => undefined);
        }),
        { contextTokens: 4096, runtime: 'test' },
      );
      const controller = new AbortController();
      const running = runner.run(prompt, { signal: controller.signal });
      await vi.advanceTimersByTimeAsync(10);
      controller.abort();
      await vi.advanceTimersByTimeAsync(STOP_GRACE_MS + 10);
      expect(await running).toEqual({ ok: true, answer: { text: 'Two words', cutOff: true } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('an engine that stops when told is waited for, and its own ending is what is kept', async () => {
    const settled = await untilStopped(Promise.resolve('done'), AbortSignal.abort(), 50);
    expect(settled).toBe('done');
    await expect(untilStopped(new Promise(() => undefined), AbortSignal.abort(), 5)).rejects.toThrow('stopped');
    await expect(untilStopped(Promise.reject(new Error('E_AI: the engine has stopped')), new AbortController().signal, 5)).rejects.toThrow('engine has stopped');
  });

  it('a second request waits for the first to end, and one stopped while it waits never reaches the engine', async () => {
    const order: string[] = [];
    let endFirst: (generated: Generated) => void = () => undefined;
    let calls = 0;
    const runner = await deviceRunner(
      engineOf((options) => {
        calls += 1;
        const mine = calls;
        order.push(`start ${mine}`);
        if (mine === 1) return new Promise<Generated>((resolve) => (endFirst = resolve));
        options.onToken('second');
        return Promise.resolve({ text: 'second', cutOff: false, tokens: 1, ms: 1 });
      }),
      { contextTokens: 4096, runtime: 'test' },
    );
    const first = runner.run(prompt, { signal: new AbortController().signal });
    const waiting = new AbortController();
    const stoppedWhileWaiting = runner.run(prompt, { signal: waiting.signal });
    const third = runner.run(prompt, { signal: new AbortController().signal });
    for (let tries = 0; tries < 20; tries += 1) await settle();
    expect(order).toEqual(['start 1']);
    waiting.abort();
    expect(await stoppedWhileWaiting).toEqual({ ok: false, failure: { kind: 'cancelled' } });
    expect(order).toEqual(['start 1']);
    endFirst({ text: 'first', cutOff: false, tokens: 1, ms: 1 });
    expect(await first).toEqual({ ok: true, answer: { text: 'first', cutOff: false } });
    expect(await third).toEqual({ ok: true, answer: { text: 'second', cutOff: false } });
    expect(order).toEqual(['start 1', 'start 2']);
  });

  it('a model that is not there, or cannot run here, is said before anything is asked', async () => {
    const missing = await deviceRunner({ ...engineOf(() => Promise.reject(new Error('never'))), status: async () => ({ kind: 'missing' }) }, { contextTokens: 4096, runtime: 'test' });
    expect(await missing.run(prompt, { signal: new AbortController().signal })).toEqual({ ok: false, failure: { kind: 'modelMissing' } });
    const loading = await deviceRunner({ ...engineOf(() => Promise.reject(new Error('never'))), status: async () => ({ kind: 'downloading', received: 1, total: 2 }) }, { contextTokens: 4096, runtime: 'test' });
    expect(await loading.run(prompt, { signal: new AbortController().signal })).toEqual({ ok: false, failure: { kind: 'modelMissing' } });
    const crashed = await deviceRunner(
      engineOf(() => Promise.reject(new Error('E_AI: the engine has stopped'))),
      { contextTokens: 4096, runtime: 'test' },
    );
    expect(await crashed.run(prompt, { signal: new AbortController().signal })).toEqual({ ok: false, failure: { kind: 'device', message: 'E_AI: the engine has stopped' } });
  });
});

describe('a failure of the model on this device says what to do, in both languages', () => {
  const cases: [string, string][] = [
    ['E_MODEL_MISSING: the on-device model is not downloaded', 'ai.modelMissing'],
    ['E_TOO_BIG: Gemma 3 4B needs 12 GB of memory, more than this computer has', 'ai.device.fail.tooBig'],
    ["E_AI_CPU: this computer's processor is too old for the AI on this device (it needs AVX2)", 'ai.device.fail.cpu'],
    ['E_TIMEOUT: this took longer than its time limit and was stopped', 'ai.device.fail.timeout'],
    ['E_AI: the engine has stopped', 'ai.device.fail.stopped'],
    ['E_AI: cannot load the model: null result from llama cpp', 'ai.device.fail.memory'],
    ['RuntimeError: Out of bounds memory access', 'ai.device.fail.memory'],
    ['E_DEVICE: no storage', 'ai.device.fail.browser'],
    ['E_AI: something nobody has seen before', 'ai.deviceFailed'],
  ];

  it('each failure the host reports has its own line', () => {
    for (const [message, key] of cases) expect(deviceFailureNote(message).key, message).toBe(key);
    expect(failureNote({ kind: 'device', message: 'E_AI: the engine has stopped' }, 'device').key).toBe('ai.device.fail.stopped');
    // An unknown one keeps the engine's words, without its code, after the line that says what to do.
    expect(deviceFailureNote('E_AI: something nobody has seen before').params).toEqual({ message: 'something nobody has seen before' });
  });

  it('every such line exists in Arabic and in English, and tells the person what to do next', () => {
    const keys = [...new Set(cases.map(([, key]) => key)), 'ai.empty', 'ai.readFailed', 'ai.chat.analysisFailed', 'ai.chat.tooLargeDevice', 'ai.chat.noTextDocument', 'ai.chat.noTextGarbled', 'ai.chat.unreadPages', 'ai.chat.unreadGarbled'];
    const english = en as Record<string, string>;
    const arabic = ar as Record<string, string>;
    for (const key of keys) {
      expect(english[key], key).toBeTruthy();
      expect(arabic[key], key).toMatch(/[\u0600-\u06FF]/);
      // More than a bare statement: a second sentence, or an instruction.
      expect(english[key]!.length, key).toBeGreaterThan(60);
      expect(arabic[key]!.length, key).toBeGreaterThan(50);
    }
    // No raw engine code is shown where a line of its own exists.
    for (const [, key] of cases.slice(0, -1)) expect(english[key], key).not.toMatch(/\{message\}|E_[A-Z]/);
  });
});

describe('the language of a summary', () => {
  it('follows the request — the chip is in the interface language — whatever the document is written in', () => {
    expect(answerIn('لخّص هذا المستند.', 'question')).toContain('Arabic');
    expect(answerIn('Summarize this document.', 'question')).toBe('Write in English.');
    // Settings › AI › Answer in: always one language.
    expect(answerIn('Summarize this document.', 'ar')).toContain('Arabic');
    expect(answerIn('لخّص هذا المستند.', 'en')).toBe('Write in English.');
  });
});
