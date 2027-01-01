import { describe, expect, it } from 'vitest';
import { EXAM } from './exam.cases';
import { WORK } from './exam.work.cases';
import { ANSWER_PROMPT, answerDecision, answerTurn, cleanAnswer, finishedAnswer, plainHistory, retryLine, summaryOfScreenOnly, onlyAFeeling, saysAFeeling, tellsTheDate } from './answer';

const now = new Date(2026, 10, 15, 9, 30);

/** Every text in an exam's case: what is asked, each of its turns, the window it is asked over. */
const everyText = (one: unknown): string[] => (typeof one === 'string' ? [one] : one && typeof one === 'object' ? Object.values(one).flatMap(everyText) : []);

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
    expect(turn).toContain("Today's date, only for working out dates and times: Sunday, 15 November 2026, 09:30.");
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
    // A formula written as LaTeX is shown in plain signs (what the lighter model wrote in the work exam).
    expect(cleanAnswer('Each hour has 60 minutes, so there are $24 \\times 60 = 1440$ minutes in a day.')).toBe('Each hour has 60 minutes, so there are 24 × 60 = 1440 minutes in a day.');
    expect(cleanAnswer('The area is \\(\\frac{1}{2} \\cdot 6 \\cdot 4 = 12\\) and $x^2 \\geq 0$.')).toBe('The area is 1/2 · 6 · 4 = 12 and x² ≥ 0.');
    expect(cleanAnswer('The tax is $15\\%$ of \\[3000\\]')).toBe('The tax is 15% of 3000');
    // Prices are not formulas, a Windows path is not one, and a formula with no plain sign stays as written.
    expect(cleanAnswer('It costs $5 in one shop and $10 in another.')).toBe('It costs $5 in one shop and $10 in another.');
    expect(cleanAnswer('Open C:\\temp\\times.txt')).toBe('Open C:\\temp\\times.txt');
    expect(cleanAnswer('$\\sum_{i=1}^{n} i$')).toBe('$\\sum_{i=1}^{n} i$');
  });

  it('shows one line that begins as a list item as a sentence, once it is finished', () => {
    expect(finishedAnswer('- 15% of 2400 is 360.')).toBe('15% of 2400 is 360.');
    expect(finishedAnswer('• مديرك هو خالد.')).toBe('مديرك هو خالد.');
    expect(finishedAnswer('- Riyadh\n- Cairo')).toBe('- Riyadh\n- Cairo');
    expect(finishedAnswer('-5 degrees')).toBe('-5 degrees');
    // While it is written it stays as written: the next line may make it a list.
    expect(cleanAnswer('- 15% of 2400 is 360.')).toBe('- 15% of 2400 is 360.');
    expect(answerDecision('- 15% of 2400 is 360.').say).toBe('15% of 2400 is 360.');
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

  it('knows a summary of a file that was made from the screen alone, so the step can say so', () => {
    const pdf = { app: 'ZOOD PDF', title: 'contract.pdf', text: 'Page 3 of the contract, as it shows.' };
    const mail = { app: 'Outlook', title: 'Inbox', text: 'Ahmed asks to move the meeting to Sunday.' };
    // A file is named, or the window is a PDF's: the summary is of the part on the screen.
    expect(summaryOfScreenOnly('summarize this contract in five points', mail, 2400)).toBe(true);
    expect(summaryOfScreenOnly('لخص لي هذا الملف', mail, 2400)).toBe(true);
    expect(summaryOfScreenOnly('summarize this', pdf, 2400)).toBe(true);
    expect(summaryOfScreenOnly('لخص هذا', { ...mail, title: 'تقرير.pdf' }, 2400)).toBe(true);
    // More on the screen than the model was given.
    expect(summaryOfScreenOnly('summarize this', { ...mail, text: 'word '.repeat(1000) }, 2400)).toBe(true);
    // A short message that was all there, a question that is no summary, or no window at all.
    expect(summaryOfScreenOnly('summarize this email', mail, 2400)).toBe(false);
    expect(summaryOfScreenOnly('لخص هذي الرسالة', mail, 2400)).toBe(false);
    expect(summaryOfScreenOnly('what does this contract say about the fee', pdf, 2400)).toBe(false);
    expect(summaryOfScreenOnly('summarize the history of Rome', null, 2400)).toBe(false);
  });
});

describe('someone who says how they feel', () => {
  it('is known by their words', () => {
    for (const words of ['عندي اجتماع مع المدير بكرة وأنا متوتر', 'تعبان اليوم', 'خايف من المقابلة', 'I am nervous about my interview', 'so tired today', 'مبسوط اليوم خلصت التقرير', 'I am so happy I finished the report']) expect(saysAFeeling(words), words).toBe(true);
    for (const words of ['احكي لي عن غزوة أحد', 'tell me a joke', 'the driver is at the door', 'احمد قال بيرسلها الأحد', 'كلم سعيد عن العقد', 'write a happy birthday message']) expect(saysAFeeling(words), words).toBe(false);
  });
  it('is all that is said, or comes with something to do', () => {
    for (const words of [
      'متضايق من زحمة الشغل هالأسبوع', "I'm excited, I start my new job on Sunday", 'زعلان لأن المشروع تأخر', 'خايف من المقابلة بكرة', 'stressed about the budget review tomorrow',
      'I feel nervous, I present to the board tomorrow', 'تعبان من كثر الاجتماعات', 'انا فخور بفريقي اليوم',
    ])
      expect(onlyAFeeling(words), words).toBe(true);
    for (const words of [
      'I am tired, make a plan for my day', 'اكتب رسالة لصديق زعلان', 'write to Sara that I am sorry and sad', 'why am I so tired', 'تعبان وش اسوي', 'how do I calm a nervous colleague?', 'good morning',
      'لخص الملف تعبان', 'translate to Arabic: I am worried',
    ])
      expect(onlyAFeeling(words), words).toBe(false);
  });
  // The lighter model is told something else first for a feeling. A request of the two exams that set it off would mean running them again.
  it('is in no request of the two exams', () => {
    const words = [...EXAM, ...WORK].flatMap((one) => everyText(one));
    expect(words.length).toBeGreaterThan(200);
    expect(words.filter(onlyAFeeling)).toEqual([]);
  });
  it('is not told the date', () => {
    expect(tellsTheDate('- اليوم هو يوم الجمعة.\n- التاريخ هو 1 يناير عام 2027.')).toBe(true);
    expect(tellsTheDate("Today's date is Friday.")).toBe(true);
    expect(tellsTheDate('خذ نفسًا عميقًا، ورتّب اجتماعات اليوم.')).toBe(false);
    expect(tellsTheDate('Take a deep breath. You will do well today.')).toBe(false);
    // A good answer, thrown away for one that read the date out (the real model, 2027-01-01).
    expect(tellsTheDate('أهلاً بك، فخرك اليوم هو دليل رائع على قوة فريقك.')).toBe(false);
    expect(tellsTheDate('Today is a big day for you, and the history of it is yours. التاريخ يكتبه الناجحون.')).toBe(false);
    expect(tellsTheDate('اليوم هو الجمعة')).toBe(true);
    expect(tellsTheDate('Today is Friday')).toBe(true);
  });
});
