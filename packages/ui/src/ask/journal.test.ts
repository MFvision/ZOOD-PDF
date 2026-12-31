import { describe, expect, it } from 'vitest';
import {
  FACTS_KEPT,
  addTurnFile,
  factsFor,
  forgetAll,
  forgetFact,
  forgetTurn,
  forgetTurns,
  keepFact,
  keepTurn,
  keptAnswer,
  memoryNotes,
  readJournal,
  recallTurns,
  recentTurns,
  refersBack,
  searchTurns,
  subjectWords,
} from './journal';

function memoryStore() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const DAY = 24 * 60 * 60_000;

describe('what Ask ZOOD remembers', () => {
  it('keeps turns and finds the earlier one a new question is about', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepTurn({ at: now - DAY, words: 'help me plan the marketing budget for Q1', say: 'Here is a plan.', text: 'Split the budget: 40% ads, 30% events.' }, store);
    keepTurn({ at: now - DAY + 1000, words: 'what is the capital of Japan', say: 'Tokyo.', text: '' }, store);
    const journal = readJournal(store);
    expect(journal.turns).toHaveLength(2);
    const found = recallTurns('what did we say yesterday about the budget?', journal, now);
    expect(found.map((turn) => turn.words)).toEqual(['help me plan the marketing budget for Q1']);
    expect(recallTurns('الميزانية', journal, now)).toEqual([]);
  });

  it('finds Arabic turns by their words, with or without al-', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepTurn({ at: now - DAY, words: 'سو لي خطة ميزانية التسويق', say: 'هذه الخطة.', text: '٤٠٪ إعلانات' }, store);
    expect(recallTurns('وش قلنا أمس عن الميزانية؟', readJournal(store), now)).toHaveLength(1);
  });

  it('keeps a fact once, and forgets it', () => {
    const store = memoryStore();
    keepFact('My manager is Khalid', 1, store);
    keepFact('my manager is khalid', 2, store);
    expect(readJournal(store).facts).toEqual([{ at: 2, text: 'my manager is khalid' }]);
    forgetFact(2, store);
    expect(readJournal(store).facts).toEqual([]);
    for (let i = 0; i < FACTS_KEPT + 5; i++) keepFact(`fact ${i}`, i, store);
    expect(readJournal(store).facts).toHaveLength(FACTS_KEPT);
    forgetAll(store);
    expect(readJournal(store)).toEqual({ turns: [], facts: [] });
  });

  it('reads a broken or foreign value as nothing remembered', () => {
    const store = memoryStore();
    store.setItem('warraq.ask.journal.v1', '{"turns":[{"at":"x"}],"facts":5}');
    expect(readJournal(store)).toEqual({ turns: [], facts: [] });
    store.setItem('warraq.ask.journal.v1', 'not json');
    expect(readJournal(store)).toEqual({ turns: [], facts: [] });
  });

  it('hears when the person points back at an earlier talk', () => {
    expect(refersBack('what did we decide yesterday about the budget?')).toBe(true);
    expect(refersBack('الشي اللي تكلمنا عنه أمس، كمله')).toBe(true);
    expect(refersBack('compress this file')).toBe(false);
  });

  it('gives the model the facts, the last conversations and the earlier ones about the subject', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepFact('Office is in Riyadh', now - 9 * DAY, store);
    keepTurn({ at: now - 3 * DAY, words: 'plan the marketing budget', say: 'Split it 40/30/30.', text: '' }, store);
    keepTurn({ at: now - 2 * 60 * 60_000, words: 'compare the two lease contracts', say: 'The second is cheaper.', text: '' }, store);
    const notes = memoryNotes('what about the budget for events?', readJournal(store), now, 'en').join('\n');
    expect(notes).toContain('Office is in Riyadh');
    // The last conversation, whatever it was about, with how long ago.
    expect(notes).toContain('2 hours ago: they said "compare the two lease contracts"');
    // The older one, because it is about the same subject.
    expect(notes).toContain('they said "plan the marketing budget"; you answered: Split it 40/30/30.');
    expect(memoryNotes('anything', { turns: [], facts: [] }, now, 'en')).toEqual([]);
  });

  it('brings in an unrelated older conversation only when two subject words meet', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepTurn({ at: now - 5 * DAY, words: 'how do I renew the office lease contract', say: 'Ask the landlord first.', text: '' }, store);
    const journal = readJournal(store);
    // One chance word in a long question does not bring it in.
    expect(recallTurns('which office chair is best for long working hours at home', journal, now)).toEqual([]);
    // Two shared words do, and so does one when the person points back.
    expect(recallTurns('who signs the lease contract for the new branch', journal, now)).toHaveLength(1);
    expect(recallTurns('what did we say about the lease last time, for the new branch in Jeddah', journal, now)).toHaveLength(1);
  });

  it('keeps the notes within their budget, the facts first', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepFact('My manager is Khalid', now - DAY, store);
    for (let i = 0; i < 6; i++)
      keepTurn({ at: now - (i + 1) * 60 * 60_000, words: `question ${i} about budget planning`, say: 'x'.repeat(200), text: '' }, store);
    const tight = memoryNotes('budget planning', readJournal(store), now, 'en', 200).join('\n');
    expect(tight).toContain('My manager is Khalid');
    expect(tight).not.toContain('question');
    expect(tight.length).toBeLessThan(400);
  });

  it('leaves the conversation still going to the follow-up, and old ones to their subject', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepTurn({ at: now - 2 * DAY, words: 'old one', say: 'a', text: '' }, store);
    keepTurn({ at: now - 60 * 60_000, words: 'an hour ago', say: 'b', text: '' }, store);
    keepTurn({ at: now - 60_000, words: 'just now', say: 'c', text: '' }, store);
    expect(recentTurns(readJournal(store), now).map((turn) => turn.words)).toEqual(['an hour ago']);
  });

  it('puts the facts about the question first when there are many', () => {
    const store = memoryStore();
    for (let i = 0; i < 20; i++) keepFact(`note number ${i} about nothing`, i, store);
    keepFact('The lease contract ends in March', 100, store);
    for (let i = 20; i < 30; i++) keepFact(`note number ${i} about nothing`, i + 200, store);
    const facts = factsFor('when does my lease contract end', readJournal(store)).map((fact) => fact.text);
    expect(facts).toContain('The lease contract ends in March');
    expect(facts).toHaveLength(8);
  });

  it('keeps a request with its steps and its files, as History shows it', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepTurn(
      {
        at: now,
        words: 'compress this and find three mice then keep them as excel',
        say: 'Compress: done.',
        text: '| Mouse | Price |',
        steps: [
          { label: 'Compress: compress this', end: 'done', note: 'Files made: 1.' },
          { label: 'Search the web: find three mice', end: 'failed', note: 'Nothing was found on the web.' },
          { label: 'Keep as Excel', end: 'stopped', note: '' },
        ],
        files: [{ path: '/docs/ZOOD PDF/Report (smaller).pdf', name: 'Report (smaller).pdf' }],
      },
      store,
    );
    const [turn] = readJournal(store).turns;
    expect(turn!.steps).toHaveLength(3);
    expect(turn!.steps![1]).toEqual({ label: 'Search the web: find three mice', end: 'failed', note: 'Nothing was found on the web.' });
    expect(turn!.files).toEqual([{ path: '/docs/ZOOD PDF/Report (smaller).pdf', name: 'Report (smaller).pdf' }]);
    // A request that only did things, and said nothing, is still a request to keep.
    keepTurn({ at: now + 10_000, words: 'rotate it', say: '', text: '', steps: [{ label: 'Rotate', end: 'done', note: 'Files made: 1.' }] }, store);
    expect(readJournal(store).turns).toHaveLength(2);
    // A step that is not well formed is left out, never the whole request.
    store.setItem(
      'warraq.ask.journal.v1',
      JSON.stringify({ turns: [{ at: 1, words: 'w', say: 's', text: '', steps: [{ label: 'x', end: 'exploded', note: '' }, { label: 'y', end: 'done', note: '' }], files: [{ path: 5 }] }], facts: [] }),
    );
    expect(readJournal(store).turns).toEqual([{ at: 1, words: 'w', say: 's', text: '', steps: [{ label: 'y', end: 'done', note: '' }] }]);
  });

  it('keeps a long answer by its whole lines, and says there was more', () => {
    expect(keptAnswer('Riyadh.')).toBe('Riyadh.');
    const row = (n: number) => `| Mouse ${n} | ${n} SAR | https://example.com/mouse-${n} |`;
    const table = ['| Mouse | Price | Page |', '|---|---|---|', ...Array.from({ length: 120 }, (_, n) => row(n + 1))].join('\n');
    const kept = keptAnswer(table);
    expect(kept.length).toBeLessThanOrEqual(4000);
    const lines = kept.split('\n');
    expect(lines[lines.length - 1]).toBe('…');
    // Every line kept is a whole row of the table.
    expect(lines.slice(2, -1).every((line, n) => line === row(n + 1))).toBe(true);
    // One long line with nowhere to break is cut where the limit falls.
    const one = keptAnswer('x'.repeat(9000));
    expect(one.length).toBeLessThanOrEqual(4000);
    expect(one.endsWith('\n…')).toBe(true);
    // And it is what a request keeps.
    const store = memoryStore();
    keepTurn({ at: 1, words: 'find mice', say: '', text: table }, store);
    expect(readJournal(store).turns[0]!.text).toBe(kept);
  });

  it('searches History by any of its words, and forgets one request or all of them', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepTurn({ at: now, words: 'what is the capital of Japan', say: 'Tokyo.', text: '' }, store);
    keepTurn(
      {
        at: now + 60_000,
        words: 'find three mice',
        say: 'Here is what I found.',
        text: '',
        steps: [{ label: 'Search the web: find three mice', end: 'done', note: '8 results found, 4 pages read.' }],
        files: [{ path: '/docs/ZOOD PDF/Mice.xlsx', name: 'Mice.xlsx' }],
      },
      store,
    );
    keepFact('My manager is Khalid', 1, store);
    const all = searchTurns(readJournal(store), '');
    expect(all.map((turn) => turn.words)).toEqual(['find three mice', 'what is the capital of Japan']);
    expect(searchTurns(readJournal(store), 'tokyo').map((turn) => turn.words)).toEqual(['what is the capital of Japan']);
    // By a file's name, and by what a step's note says.
    expect(searchTurns(readJournal(store), 'mice.xlsx')).toHaveLength(1);
    expect(searchTurns(readJournal(store), 'pages read')).toHaveLength(1);
    expect(searchTurns(readJournal(store), 'budget')).toEqual([]);
    forgetTurn(now, store);
    expect(readJournal(store).turns.map((turn) => turn.words)).toEqual(['find three mice']);
    forgetTurns(store);
    // The history goes; what the person asked to be remembered stays.
    expect(readJournal(store)).toEqual({ turns: [], facts: [{ at: 1, text: 'My manager is Khalid' }] });
  });

  it('adds a file made later from an answer to the request it came from', () => {
    const store = memoryStore();
    const now = Date.UTC(2026, 10, 15, 9);
    keepTurn({ at: now, words: 'what is the capital of Japan', say: 'Tokyo.', text: '' }, store);
    const file = { path: '/docs/ZOOD PDF/Capital.pdf', name: 'Capital.pdf' };
    addTurnFile(now, file, store);
    addTurnFile(now, file, store);
    expect(readJournal(store).turns[0]!.files).toEqual([file]);
    // No request was kept at that time: nothing is added anywhere.
    addTurnFile(now + 5, { path: '/docs/Other.pdf', name: 'Other.pdf' }, store);
    expect(readJournal(store).turns[0]!.files).toEqual([file]);
  });

  it('takes the subject words, not the small ones, and meets a word in its other forms', () => {
    expect(subjectWords('what did we say about the budget')).toEqual(['say', 'budget']);
    expect(subjectWords('contracts')).toEqual(subjectWords('contract'));
    expect(subjectWords('بالعقود')).toEqual(subjectWords('العقود'));
    expect(subjectWords('ميزانيتي')).toEqual(subjectWords('الميزانية'));
  });

  it('keeps a step that was answered in words as that, neither done nor failed', () => {
    const store = memoryStore();
    keepTurn({ at: 5, words: 'email this to Ahmed', say: 'I can write it.', text: '', steps: [{ label: 'Do', end: 'answered', note: 'Only words.' }] }, store);
    expect(readJournal(store).turns[0]!.steps).toEqual([{ label: 'Do', end: 'answered', note: 'Only words.' }]);
  });
});
