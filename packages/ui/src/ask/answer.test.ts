import { describe, expect, it } from 'vitest';
import { ANSWER_PROMPT, answerDecision, answerTurn, cleanAnswer, plainHistory, retryLine } from './answer';

const now = new Date(2026, 10, 15, 9, 30);

describe('an answer in plain words', () => {
  it('gives the model the same short instructions for every answer', () => {
    expect(ANSWER_PROMPT).toContain('Reply in the language the person used');
    expect(ANSWER_PROMPT).toContain('Never invent facts');
    // The engine keeps what never changes: nothing of the moment may be in it.
    expect(ANSWER_PROMPT).not.toMatch(/\b20\d\d\b/);
  });

  it("puts what bears on the question in the person's turn: the date, the notes, the files, the window", () => {
    const turn = answerTurn('what does it say about notice?', null, {
      now,
      language: 'en',
      notes: ['What you remember about the person:', '- My manager is Khalid', ''],
      about: 'I am the IT director.',
      files: ['Lease.pdf'],
      window: { app: 'Outlook', title: 'Lease renewal', text: 'Please confirm by Thursday.' },
    });
    expect(turn).toContain('Today is Sunday, 15 November 2026, 09:30.');
    expect(turn).toContain('I am the IT director.');
    expect(turn).toContain('- My manager is Khalid');
    expect(turn).toContain('- Lease.pdf');
    expect(turn).toContain('The person was working in: Outlook — Lease renewal.');
    expect(turn).toContain('<window>\nPlease confirm by Thursday.\n</window>');
    expect(turn).toContain('The person said: what does it say about notice?');
    expect(turn.trimEnd().endsWith('Reply in English.')).toBe(true);
  });

  it('names the question to answer when the rest of the message was done by other steps', () => {
    const turn = answerTurn('وش عاصمة اليابان', 'صغر الملف وقل لي وش عاصمة اليابان', { now, language: 'ar', notes: [] });
    expect(turn).toContain('The person said: صغر الملف وقل لي وش عاصمة اليابان');
    expect(turn).toContain('ZOOD does the rest of that itself. Answer this now:\nوش عاصمة اليابان');
    expect(turn.trimEnd().endsWith('Reply in Arabic.')).toBe(true);
    // The whole message said once when it is all a question.
    expect(answerTurn('hello', 'hello', { now, language: 'en', notes: [] })).not.toContain('Answer this now');
  });

  it('shows an answer without its thinking, its Markdown marks, or a stray word of another script', () => {
    expect(cleanAnswer('<think>the user asks</think>\n\nTokyo.')).toBe('Tokyo.');
    // Still thinking: nothing to show yet.
    expect(cleanAnswer('<think>the user asks')).toBe('');
    expect(cleanAnswer('## Result\n**Tokyo** is the capital.   \nIt is large.')).toBe('Result\nTokyo is the capital.\nIt is large.');
    expect(cleanAnswer('عاصمة اليابان هي 东京 طوكيو.')).toBe('عاصمة اليابان هي  طوكيو.');
    // A table keeps its lines.
    expect(cleanAnswer('| A | B |\n| --- | --- |\n| 1 | 2 |')).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |');
  });

  it('says a short answer whole, and the first line of a longer one', () => {
    expect(answerDecision('Tokyo.')).toMatchObject({ act: 'answer', say: 'Tokyo.', text: '' });
    const long = answerDecision('Tokyo is the capital of Japan.\nIt has about 14 million people.\nIt was once called Edo.');
    expect(long.say).toBe('Tokyo is the capital of Japan.');
    expect(long.text).toBe('It has about 14 million people.\nIt was once called Edo.');
    // A list from its first line: nothing is said for it, it is all to read.
    const list = answerDecision('- one\n- two\n- three');
    expect(list.say).toBe('');
    expect(list.text).toBe('- one\n- two\n- three');
    expect(answerDecision('   ')).toMatchObject({ say: '', text: '' });
  });

  it('puts the answer before in front of a reply to it, while it is fresh', () => {
    const turn = { words: 'what is the capital of Japan', say: 'Tokyo.', text: 'It has about 14 million people.', url: null, at: now.getTime() };
    expect(plainHistory(turn, now.getTime() + 60_000)).toEqual([
      { role: 'user', content: 'what is the capital of Japan' },
      { role: 'assistant', content: 'Tokyo.\nIt has about 14 million people.' },
    ]);
    expect(plainHistory(turn, now.getTime() + 60 * 60_000)).toEqual([]);
    expect(plainHistory(null, now.getTime())).toEqual([]);
  });

  it('asks a second try for what the first one missed', () => {
    expect(retryLine('shorter', 'en')).toContain('at most 120 words');
    expect(retryLine('language', 'ar')).toContain('Arabic');
    expect(retryLine('language', 'en')).toContain('English, not in Arabic');
    expect(retryLine('plain', 'en')).toBe('');
  });
});
