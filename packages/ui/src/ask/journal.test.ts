import { describe, expect, it } from 'vitest';
import { FACTS_KEPT, factsFor, forgetAll, forgetFact, keepFact, keepTurn, memoryNotes, readJournal, recallTurns, recentTurns, refersBack, subjectWords } from './journal';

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

  it('takes the subject words, not the small ones, and meets a word in its other forms', () => {
    expect(subjectWords('what did we say about the budget')).toEqual(['say', 'budget']);
    expect(subjectWords('contracts')).toEqual(subjectWords('contract'));
    expect(subjectWords('بالعقود')).toEqual(subjectWords('العقود'));
    expect(subjectWords('ميزانيتي')).toEqual(subjectWords('الميزانية'));
  });
});
