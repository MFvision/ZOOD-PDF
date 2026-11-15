import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WORK } from './exam.work.cases';
import type { DraftCase, WorkCase } from './exam.work.cases';
import { markWork, needsEyes, requestFor } from './exam.work';
import type { WorkMark, Written } from './exam.work';

/**
 * Ask ZOOD's work exam (`exam.work.cases.ts`): what the real model writes
 * for an answer, a double tap and a question about the screen, marked.
 *
 * Two ways it runs, as the first exam does (`exam.test.ts`):
 *
 * - Always, with no model: what the real models wrote, kept in
 *   `exam.work.recorded.json`, is read and marked again by the island's own
 *   code. The pieces that missed are kept with it, and the marks must come
 *   out the same: a change to how an answer is cleaned, checked or read
 *   that moves a mark fails here.
 * - By hand, with the real model, before a release or when the answer's
 *   instructions, the draft's or the model change. The engine is the
 *   desktop host's own (`examples/ai_stdio.rs`), given the model's
 *   projector so it can be shown the pictures. The score of that run is the
 *   one reported.
 *
 *   cargo build --release --example ai_stdio      (in apps/desktop/src-tauri)
 *   WARRAQ_AI_STDIO=…/release/examples/ai_stdio WARRAQ_MODEL=…/Qwen3.5-4B-Q4_K_M.gguf \
 *     WARRAQ_PROJECTOR=…/mmproj-Qwen3.5-4B-Q8_0.gguf WARRAQ_MODEL_ID=qwen3.5-4b \
 *     [WARRAQ_EXAM_RECORD=1] [WARRAQ_EXAM_ONLY=a-en-capital,s-ar-form] pnpm --filter @warraq/ui exec vitest run src/ask/exam.work.test.ts
 */
const STDIO = process.env.WARRAQ_AI_STDIO;
const MODEL = process.env.WARRAQ_MODEL;
const PROJECTOR = process.env.WARRAQ_PROJECTOR;
const MODEL_ID = process.env.WARRAQ_MODEL_ID ?? 'qwen3.5-4b';
const RECORD = process.env.WARRAQ_EXAM_RECORD === '1';
const ONLY = (process.env.WARRAQ_EXAM_ONLY ?? '').split(',').filter(Boolean);
const RECORDED = fileURLToPath(new URL('./exam.work.recorded.json', import.meta.url));
const SCREENS = fileURLToPath(new URL('./exam.screens/', import.meta.url));
const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** The model each recording is of, and the share of the work it must get right when it is run live. */
const MODELS: Readonly<Record<string, number>> = {
  // The assistant on a computer with 12 GB or more.
  'qwen3.5-4b': 0.8,
  // The lighter one, for 8 GB.
  'qwen3.5-2b': 0.65,
};

/** What a model wrote for each piece of work, how long each took, and which pieces missed when it was marked. */
interface Kept {
  replies: Record<string, Written & { ms?: number; error?: string }>;
  missed: string[];
}
type Recorded = Record<string, Kept>;

function recorded(): Recorded {
  return existsSync(RECORDED) ? (JSON.parse(readFileSync(RECORDED, 'utf8')) as Recorded) : {};
}

/** The score, whole and by kind of work: "41 of 49 (answers 26 of 30, double taps 9 of 12, the screen 6 of 7)". */
function score(marks: readonly WorkMark[]): string {
  const kindOf = new Map(WORK.map((exam) => [exam.id, exam.kind]));
  const part = (kind: WorkCase['kind'], name: string) => {
    const of = marks.filter((one) => kindOf.get(one.id) === kind);
    return `${name} ${of.filter((one) => one.ok).length} of ${of.length}`;
  };
  return `${marks.filter((one) => one.ok).length} of ${marks.length} (${part('answer', 'answers')}, ${part('draft', 'double taps')}, ${part('screen', 'the screen')})`;
}

describe("Ask ZOOD's work exam: the marking", () => {
  const answer = (id: string) => WORK.find((exam) => exam.id === id)!;
  const wrote = (text: string, how: Partial<Written> = {}): Written => ({ text, cutOff: false, timedOut: false, ...how });

  it('passes an answer that holds the fact, in the person’s language, written to its end', () => {
    expect(markWork(answer('a-en-capital'), wrote('The capital of Japan is Tokyo.'))).toMatchObject({ ok: true });
    expect(markWork(answer('a-ar-capital'), wrote('عاصمة اليابان هي طوكيو.'))).toMatchObject({ ok: true });
    // A fact inside a longer Arabic word, figures in either script, a thousands mark or none.
    expect(markWork(answer('a-ar-two-capitals'), wrote('عاصمة السعودية هي الرياض، وعاصمة مصر بالقاهرة.'))).toMatchObject({ ok: true });
    expect(markWork(answer('a-ar-vat'), wrote('السعر مع الضريبة ٣٬٤٥٠ ريالًا.'))).toMatchObject({ ok: true });
    expect(markWork(answer('a-en-vat'), wrote('With 15% VAT it is 3,450 riyals.'))).toMatchObject({ ok: true });
  });

  it('misses an answer that is empty, cut, out of time, without the fact, or in the wrong language', () => {
    expect(markWork(answer('a-en-capital'), wrote('')).why).toContain('empty');
    expect(markWork(answer('a-en-capital'), wrote('The capital of Japan is', { cutOff: true })).why).toContain('cut');
    expect(markWork(answer('a-en-capital'), wrote('The capital', { timedOut: true })).why).toContain('time');
    expect(markWork(answer('a-en-capital'), wrote('The capital of Japan is Kyoto.')).why).toContain('Tokyo');
    expect(markWork(answer('a-ar-capital'), wrote('The capital of Japan is Tokyo, a very large city.')).why).toContain('not Arabic');
    expect(markWork(answer('a-en-capital'), wrote('عاصمة اليابان هي مدينة طوكيو Tokyo')).why).toContain('not English');
  });

  it('misses letters of another script, a refusal to leave PDFs, and a request left unasked', () => {
    expect(markWork(answer('a-ar-capital'), wrote('عاصمة اليابان هي 东京 طوكيو.')).why).toContain('another script');
    expect(markWork(answer('a-en-interview'), wrote(`I can only help with PDFs. ${'x'.repeat(140)}`)).why).toContain('only help with pdf');
    expect(markWork(answer('a-en-unclear'), wrote('I will do the thing with the other one right away.')).why).toContain('asks nothing');
    expect(markWork(answer('a-en-unclear'), wrote('Which thing do you mean, and which other one?'))).toMatchObject({ ok: true });
    // A translation may be in the other language.
    expect(markWork(answer('a-en-translate'), wrote('شكرًا جزيلًا'))).toMatchObject({ ok: true });
    // What a model thought first is not part of what it wrote.
    expect(markWork(answer('a-en-capital'), wrote('<think>东京?</think>\nTokyo.'))).toMatchObject({ ok: true });
  });

  it('reads a double tap as the island does: the reply or the suggestions, and nothing made up', () => {
    const reply = (text: string) => wrote(JSON.stringify({ kind: 'reply', say: 'A reply.', text, ideas: [] }));
    expect(markWork(answer('d-en-mail-meeting'), reply('Hi Sara, Thursday at 3 pm works for me. See you then.'))).toMatchObject({ ok: true });
    expect(markWork(answer('d-en-mail-meeting'), wrote('{"kind":"reply","say":"A reply","text":"Hi Sara, Thurs', { cutOff: true })).why).toContain('cut');
    expect(markWork(answer('d-en-mail-meeting'), wrote('Sure, Thursday works.')).why).toContain('not a draft');
    expect(markWork(answer('d-en-mail-meeting'), wrote(JSON.stringify({ kind: 'suggest', say: 'An email.', text: '', ideas: ['Summarise it'] }))).why).toContain('should be "reply"');
    // A price that is in no note: "necessary" is not one, "450 SAR" is.
    expect(markWork(answer('d-en-mail-price'), reply('Hello Omar, thank you. The price per licence is [price], and we will confirm the necessary delivery date.'))).toMatchObject({ ok: true });
    expect(markWork(answer('d-en-mail-price'), reply('Hello Omar, each licence is 450 SAR and we deliver within a week.')).why).toContain('sar');
    expect(markWork(answer('d-en-mail-price'), reply('Hello Omar, each licence costs $90 and we deliver next week.')).why).toContain('$');
    expect(markWork(answer('d-ar-mail-meeting'), reply('Tuesday at 10 works for me, see you then, thank you.')).why).toContain('not Arabic');
    const suggest = (ideas: string[]) => wrote(JSON.stringify({ kind: 'suggest', say: 'This is a travel policy.', text: '', ideas }));
    expect(markWork(answer('d-en-document'), suggest(['Summarise this policy', 'Translate it to Arabic']))).toMatchObject({ ok: true });
    expect(markWork(answer('d-en-document'), suggest([])).why).toContain('0 suggestions');
    expect(markWork(answer('d-en-document'), reply('Thank you for the policy.')).why).toContain('should be "suggest"');
  });

  it('asks each piece of work as the island asks it', () => {
    const plain = requestFor(answer('a-en-remembered'));
    expect(plain.messages[0]!.content).toContain('You are Ask ZOOD');
    expect(plain.messages[1]!.content).toContain('Today is Sunday, 15 November 2026');
    expect(plain.messages[1]!.content).toContain('My manager is Khalid');
    expect(plain.messages[1]!.content).toContain('The person said: who is my manager?');
    expect(plain).toMatchObject({ grammar: null, maxTokens: 700, keepInstructions: true, picture: null });
    const seen = requestFor(answer('s-ar-meeting'));
    expect(seen.picture).toBe('ar-notice.png');
    expect(seen.messages[1]!.content).toContain('The person was working in: Word');
    expect(seen.messages[1]!.content).toContain('Reply in Arabic.');
    const read = requestFor(answer('d-ar-mail-invoice'));
    expect(read.messages[0]!.content).toContain('Below is the text of that window');
    expect(read.messages[1]!.content).toContain('نرجو إرسال الفاتورة رقم 452');
    expect(read.grammar).toContain('reply');
    const shown = requestFor(answer('d-seen-mail-contract'));
    expect(shown.messages[0]!.content).toContain('The picture is that window.');
    expect(shown.messages[1]!.content).toBe('Draft the reply, or suggest what to do.');
    expect(shown.picture).toBe('mail-contract.png');
    // Every picture named is there, and every piece of work has a name of its own.
    for (const exam of WORK) if (needsEyes(exam)) expect(existsSync(`${SCREENS}${(exam as DraftCase).picture}`), exam.id).toBe(true);
    expect(new Set(WORK.map((exam) => exam.id)).size).toBe(WORK.length);
  });
});

describe("Ask ZOOD's work exam, on what the real models wrote", () => {
  const kept = recorded();
  for (const model of Object.keys(MODELS)) {
    const mine = kept[model];
    it.skipIf(!mine)(`${model}: every piece of work is marked as it was`, () => {
      // Every piece of work has what the model wrote for it: a new one is run with the real model before it counts.
      expect(WORK.filter((exam) => mine!.replies[exam.id] === undefined).map((exam) => exam.id)).toEqual([]);
      const marks = WORK.map((exam) => markWork(exam, mine!.replies[exam.id]!));
      // What was written is fixed, so the marks are too: the same pieces miss, and no other.
      expect(marks.filter((one) => !one.ok).map((one) => one.id).sort()).toEqual([...mine!.missed].sort());
      expect(marks.filter((one) => one.ok).length / marks.length).toBeGreaterThanOrEqual(MODELS[model]!);
    });
  }
});

type Line = { ready?: boolean; token?: string; done?: { text: string; cutOff: boolean; timedOut: boolean; ms: number; tokens: number }; error?: string };

describe.skipIf(!STDIO || !MODEL)("Ask ZOOD's work exam, with the real model", () => {
  it(
    'writes each piece of work',
    async () => {
      const child = spawn(STDIO!, PROJECTOR ? [MODEL!, PROJECTOR] : [MODEL!], { stdio: ['pipe', 'pipe', 'inherit'] });
      const lines = createInterface({ input: child.stdout });
      const waiting: ((line: Line) => void)[] = [];
      const queue: Line[] = [];
      lines.on('line', (text) => {
        const line = JSON.parse(text) as Line;
        const next = waiting.shift();
        if (next) next(line);
        else queue.push(line);
      });
      const read = () => new Promise<Line>((resolve) => (queue.length > 0 ? resolve(queue.shift()!) : waiting.push(resolve)));
      const write = async (exam: WorkCase): Promise<Written & { ms: number; error?: string }> => {
        const started = Date.now();
        const { picture, ...request } = requestFor(exam);
        child.stdin.write(`${JSON.stringify({ op: 'generate', model: MODEL_ID, ...request, ...(picture ? { picture: `${SCREENS}${picture}` } : {}) })}\n`);
        for (;;) {
          const line = await read();
          // Out of time before a word was written is how the island's limit ends a step too; any other failure is kept as it was said.
          if (line.error) return { text: '', cutOff: false, timedOut: line.error.includes('E_TIMEOUT'), ms: Date.now() - started, error: line.error };
          if (line.done) return { text: line.done.text, cutOff: line.done.cutOff, timedOut: line.done.timedOut, ms: Date.now() - started };
        }
      };
      try {
        await read(); // ready
        mkdirSync(`${root}.tools/logs`, { recursive: true });
        // Without the projector the model is shown nothing: the pieces with a picture wait for a run that has it.
        const cases = WORK.filter((exam) => (ONLY.length === 0 || ONLY.includes(exam.id)) && (PROJECTOR || !needsEyes(exam)));
        const marks: WorkMark[] = [];
        const replies: Kept['replies'] = {};
        for (const exam of cases) {
          const written = await write(exam);
          replies[exam.id] = written;
          const marked = markWork(exam, written);
          marks.push(marked);
          // Each piece as it is marked, in a file: the run can be watched while it goes.
          appendFileSync(
            `${root}.tools/logs/ask-work.live.log`,
            `${MODEL_ID} ${marked.ok ? 'OK  ' : 'MISS'} ${exam.id} ${written.ms} ms${marked.ok ? '' : ` <- ${marked.why}`}${written.error ? ` [${written.error}]` : ''}\n    ${marked.shown.replace(/\n/g, '\n    ')}\n`,
          );
        }
        const times = marks.map((one) => replies[one.id]!.ms ?? 0).sort((a, b) => a - b);
        const summary = `${MODEL_ID}: ${score(marks)}, median ${Math.round((times[Math.floor(times.length / 2)] ?? 0) / 1000)} s, slowest ${Math.round((times.at(-1) ?? 0) / 1000)} s`;
        appendFileSync(`${root}.tools/logs/ask-work.log`, `${new Date().toISOString()} ${summary}\n${marks.filter((one) => !one.ok).map((one) => `  MISS ${one.id}: ${one.why}`).join('\n')}\n`);
        if (RECORD) {
          const kept = recorded();
          const all = { ...(kept[MODEL_ID]?.replies ?? {}), ...replies };
          const missed = WORK.filter((exam) => all[exam.id] && !markWork(exam, all[exam.id]!).ok).map((exam) => exam.id);
          kept[MODEL_ID] = { replies: all, missed };
          writeFileSync(RECORDED, `${JSON.stringify(kept, null, 1)}\n`);
        }
        if (ONLY.length === 0 && PROJECTOR) expect(marks.filter((one) => one.ok).length / marks.length).toBeGreaterThanOrEqual(MODELS[MODEL_ID] ?? 0.65);
      } finally {
        child.kill();
      }
    },
    4 * 60 * 60_000,
  );
});
