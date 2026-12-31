import { describe, expect, it } from 'vitest';
import en from '../../i18n/en.json';
import type { FormFieldInfo, FormModel, PageRect } from '../../forms/formTypes';
import type { SpannedLine } from '../extras/formFill';
import { emptyWallet, newProfile } from '../profile/wallet';
import { spokenPieces } from './aloud';
import { asksToFill } from './converse';
import { questionsOf } from './formQuestions';
import type { FormQuestions, Values } from './formQuestions';
import { answersIn, begin, ended, heard, refused, wrote } from './formTalk';
import type { Step } from './formTalk';

const HEARING = { lang: 'en' as const, today: new Date(2026, 11, 31) };

/** A line of the page, each letter 6 points wide, from `x`; a right-to-left one ends there. */
const line = (text: string, x: number, y: number): SpannedLine => {
  const rtl = /[؀-ۿ]/.test(text);
  const chars = [...text];
  const width = chars.length * 6;
  const x0 = rtl ? x - width : x;
  return { text, x: x0, y, width, height: 12, direction: rtl ? 'rtl' : 'ltr', spans: chars.map((_, at): [number, number] => (rtl ? [x - (at + 1) * 6, x - at * 6] : [x0 + at * 6, x0 + (at + 1) * 6])) } as SpannedLine;
};
const joined = (...parts: SpannedLine[]): SpannedLine => {
  const x = Math.min(...parts.map((p) => p.x));
  const right = Math.max(...parts.map((p) => p.x + p.width));
  return { ...parts[0]!, text: parts.map((p) => p.text).join(' '), x, width: right - x, spans: parts.flatMap((p, at) => [...(at > 0 ? [[p.x, p.x] as const] : []), ...(p.spans ?? [])]) };
};
const field = (name: string, type: FormFieldInfo['type'], rects: PageRect | PageRect[], more: Partial<FormFieldInfo> = {}): FormFieldInfo => ({
  name,
  type,
  value: type === 'checkbox' || type === 'radio' ? 'Off' : '',
  tooltip: null,
  readOnly: false,
  widgets: (typeof rects[0] === 'number' ? [rects as PageRect] : (rects as PageRect[])).map((rect) => ({ page: 0, rect })),
  scripts: { keystroke: null, format: null, validate: null, calculate: null },
  supported: true,
  format: null,
  range: null,
  calculate: null,
  ...more,
});
const read = (fields: FormFieldInfo[], lines: SpannedLine[], details: Record<string, string> = {}, live?: Values): FormQuestions => {
  const model: FormModel = { xfa: 'none', order: [], fields, notRun: [] };
  const profile = newProfile('Me');
  Object.assign(profile.details, details);
  const wallet = { ...emptyWallet('Me'), profiles: [profile] };
  return questionsOf(model, () => lines, live ?? Object.fromEntries(fields.map((one) => [one.name, one.value])), profile, wallet);
};
const box = (y: number, x = 200): PageRect => [x, y - 2, x + 200, y + 14];
const tick = (y: number, x: number): PageRect => [x, y, x + 12, y + 12];

describe('the questions of a form', () => {
  it('asks for each field in reading order, by its own words, and offers what My details holds', () => {
    const { questions, left } = read(
      [field('b', 'text', box(140)), field('a', 'text', box(100)), field('sig', 'signature', box(180)), field('done', 'text', box(220), { value: 'x' })],
      [line('Full name:', 50, 100), line('Mobile:', 50, 140), line('Signature:', 50, 180), line('City:', 50, 220)],
      { nameEn: 'Sara Ali' },
    );
    expect(questions.map((one) => [one.kind, one.label, one.kind === 'text' && one.takes, one.kind === 'text' && one.known])).toEqual([
      ['text', 'Full name', 'text', 'Sara Ali'],
      ['text', 'Mobile', 'phone', ''],
    ]);
    expect(left.map((one) => one.why)).toEqual(['sign']);
  });

  it("never offers the person's own details for somebody else", () => {
    const { questions } = read(
      [field('n1', 'text', box(100)), field('n2', 'text', box(180)), field('m', 'text', box(220))],
      [line('Name:', 50, 100), line('Emergency contact', 50, 150), line('Name:', 50, 180), line('Manager mobile:', 50, 220)],
      { nameEn: 'Sara Ali', phone: '0501234567' },
    );
    expect(questions.map((one) => [one.label, one.kind === 'text' ? one.known : null, one.kind === 'text' && one.lesson !== null])).toEqual([
      ['Name', 'Sara Ali', true],
      ['Emergency contact: Name', '', false],
      ['Emergency contact: Manager mobile', '', false],
    ]);
  });

  // A33 (2026-12-31): only the nearest heading was read, and only a person the rule could name.
  it("offers nothing of the person's own where the page may be about somebody else, and keeps no lesson from it", () => {
    const { questions } = read(
      [field('a', 'text', box(100)), field('b', 'text', box(210)), field('c', 'text', box(300)), field('d', 'text', box(400))],
      [line('Mobile:', 50, 100), line('Guarantor details', 50, 150), line('Please print clearly', 50, 180), line('Mobile:', 50, 210), line('Zorgle details', 50, 270), line('Mobile:', 50, 300), line('Uncle mobile:', 50, 400)],
      { phone: '0501234567' },
    );
    expect(questions.map((one) => (one.kind === 'text' ? [one.known, one.lesson !== null] : null))).toEqual([
      ['0501234567', true],
      ['', false],
      ['', false],
      ['', false],
    ]);
  });
  it('nor a title with the name of the clinic over it', () => {
    const { questions } = read([field('a', 'text', box(100))], [line('Riyadh clinic', 50, 20), line('Doctor visit form', 50, 50), line('Mobile:', 50, 100)], { phone: '0501234567' });
    expect(questions.map((one) => (one.kind === 'text' ? one.known : null))).toEqual(['0501234567']);
  });
  it('does not take the title of the page for whose details are asked', () => {
    const { questions } = read([field('n', 'text', box(100))], [line('Insurance department', 50, 60), line('Name:', 50, 100)], { nameEn: 'Sara Ali' });
    expect(questions).toMatchObject([{ label: 'Name', known: 'Sara Ali' }]);
  });

  it('leaves passwords, cards, one-letter boxes and boxes with no words to the person', () => {
    const { questions, left } = read(
      [field('p', 'text', box(100)), field('c', 'text', box(140)), field('Text1', 'text', box(300)), field('o', 'text', box(180), { maxLength: 1 }), field('ro', 'text', box(220), { readOnly: true })],
      [line('Password:', 50, 100), line('Card number:', 50, 140), line('Grade:', 50, 180), line('Office use:', 50, 220)],
    );
    expect(questions).toEqual([]);
    expect(left.map((one) => one.why)).toEqual(['private', 'private', 'unclear', 'unclear']);
  });

  it('reads the words of a tick box on the side where every box has some', () => {
    const { questions } = read(
      [field('s', 'checkbox', tick(100, 50), { states: ['Yes'] }), field('m', 'checkbox', tick(100, 150), { states: ['On'] })],
      [joined(line('Single', 66, 100), line('Married', 166, 100))],
    );
    expect(questions.map((one) => [one.label, one.kind === 'tick' && one.set])).toEqual([['Single', { s: 'Yes' }], ['Married', { m: 'On' }]]);
    const before = read(
      [field('s', 'checkbox', tick(100, 90), { states: ['Yes'] }), field('m', 'checkbox', tick(100, 200), { states: ['Yes'] })],
      [joined(line('Single', 50, 100), line('Married', 154, 100))],
    );
    expect(before.questions.map((one) => one.label)).toEqual(['Single', 'Married']);
  });

  it('leaves a tick box whose words could be either side', () => {
    const { questions, left } = read([field('x', 'checkbox', tick(100, 100), { states: ['Yes'] })], [joined(line('Tea', 78, 100), line('Milk', 116, 100))]);
    expect(questions).toEqual([]);
    expect(left).toHaveLength(1);
  });

  it('never ticks what agrees, declares or authorises', () => {
    const { questions, left } = read(
      [field('a', 'checkbox', tick(100, 50), { states: ['Yes'] }), field('b', 'checkbox', tick(140, 400), { states: ['Yes'] })],
      [line('I agree to the terms', 66, 100), line('أقر بصحة البيانات', 396, 140)],
    );
    expect(questions).toEqual([]);
    expect(left.map((one) => one.why)).toEqual(['agree', 'agree']);
  });

  it('asks a Yes box beside a No box as one question', () => {
    const { questions } = read(
      [field('y', 'checkbox', tick(100, 220), { states: ['Yes'] }), field('n', 'checkbox', tick(100, 280), { states: ['Yes'] })],
      [joined(line('Do you smoke?', 50, 100), line('Yes', 236, 100), line('No', 296, 100))],
    );
    expect(questions).toMatchObject([{ kind: 'choice', label: 'Do you smoke?', choices: [{ label: 'Yes', set: { y: 'Yes' } }, { label: 'No', set: { n: 'Yes' } }] }]);
  });

  it('asks radio buttons as one choice, and a list without its "Select…"', () => {
    const { questions } = read(
      [
        field('g', 'radio', [tick(100, 150), tick(100, 230)], { states: ['0', '1'], options: ['M', 'F'] }),
        field('city', 'choice', box(140), { value: '', options: ['', 'r', 'j'], optionLabels: ['Select a city', 'Riyadh', 'Jeddah'] }),
      ],
      [joined(line('Gender', 50, 100), line('Male', 166, 100), line('Female', 246, 100)), line('City:', 50, 140)],
      {},
    );
    expect(questions).toMatchObject([
      { kind: 'choice', label: 'Gender', choices: [{ label: 'Male', set: { g: '0' }, or: { g: 'M' } }, { label: 'Female', set: { g: '1' }, or: { g: 'F' } }] },
      { kind: 'choice', label: 'City', choices: [{ label: 'Riyadh', set: { city: 'Riyadh' } }, { label: 'Jeddah', set: { city: 'Jeddah' } }] },
    ]);
  });

  it('reads an Arabic form from the right', () => {
    const { questions } = read(
      [field('b', 'text', [50, 98, 150, 114]), field('a', 'text', [300, 98, 420, 114]), field('t', 'checkbox', tick(140, 480), { states: ['Yes'] })],
      [joined(line('الاسم:', 500, 100), line('الجوال:', 220, 100)), line('متزوج', 476, 140)],
      { nameAr: 'سارة العلي' },
    );
    expect(questions.map((one) => [one.names[0], one.label])).toEqual([['a', 'الاسم'], ['b', 'الجوال'], ['t', 'متزوج']]);
  });
});

/* ------------------------------------------------------- the conversation */

const FORM = () =>
  read(
    [
      field('name', 'text', box(100)),
      field('mobile', 'text', box(140), { maxLength: 10 }),
      field('dob', 'text', box(180)),
      field('m', 'checkbox', tick(220, 50), { states: ['Yes'] }),
      field('city', 'choice', box(260), { options: ['Riyadh', 'Jeddah'] }),
      field('sig', 'signature', box(300), { tooltip: 'Signature' }),
    ],
    [line('Full name:', 50, 100), line('Mobile:', 50, 140), line('Date of birth:', 50, 180), line('Married', 66, 220), line('City:', 50, 260)],
    { nameEn: 'Sara Ali' },
  );
const start = () => {
  const { questions, left } = FORM();
  return begin(questions, left, 'en');
};
const keys = (step: Step) => step.say.map((one) => one.key);
const says = (step: Step, words: string) => heard(step.talk, words, HEARING);
const written = (step: Step, before: Values = {}) => wrote(step.talk, before, 'en');

describe('filling a form in by talking', () => {
  it('goes through a whole form, writing only what was confirmed', () => {
    let step = start();
    expect(keys(step)).toEqual(['talk.form.begin', 'talk.form.known']);
    expect(step.write).toBeUndefined();
    step = says(step, 'Yes.');
    expect(step.write?.set).toEqual({ name: 'Sara Ali' });
    step = written(step, { name: '' });
    expect(keys(step)).toEqual(['talk.form.ask']);

    step = says(step, 'zero five oh, one two three, four five six seven');
    expect(step.write).toBeUndefined();
    expect(step.say[0]).toMatchObject({ key: 'talk.form.right', params: { value: '0501234567' } });
    // Misheard: the right one after the "no" is said back too.
    step = says(step, "No, it's 0507654321");
    expect(step.write).toBeUndefined();
    expect(step.say[0]?.params?.value).toBe('0507654321');
    step = says(step, 'correct');
    expect(step.write?.set).toEqual({ mobile: '0507654321' });
    step = written(step, { mobile: '' });

    step = says(step, '7 March 1990');
    expect(step.say[0]).toMatchObject({ params: { value: '07/03/1990' }, spoken: { value: '7 March 1990' } });
    step = written(says(step, 'yes'), { dob: '' });

    expect(keys(step)).toEqual(['talk.form.tick']);
    step = says(step, 'Yes');
    expect(step.write?.set).toEqual({ m: 'Yes' });
    step = written(step, { m: 'Off' });
    expect(keys(step)).toEqual(['talk.form.ticked', 'talk.form.choose']);

    step = says(step, 'Jeddah');
    expect(step.write?.set).toEqual({ city: 'Jeddah' });
    step = written(step, { city: '' });
    expect(step.talk.stage).toBe('over');
    expect(step.say).toMatchObject([{ key: 'talk.form.chosen' }, { key: 'talk.form.done', params: { count: 5 } }, { key: 'talk.form.leftNamed', params: { labels: 'Signature' } }, { key: 'talk.form.check' }]);
  });

  it('writes nothing for silence, a guess, a "no" or a "skip"', () => {
    let step = start();
    for (const words of ['', '  ', 'no', 'skip']) {
      const next = says(step, words);
      expect(next.write).toBeUndefined();
      step = next;
    }
    expect(step.talk.at).toBe(1);
    // A number that is none is asked for again, and typing offered the second time.
    step = says(step, 'I am not sure');
    expect(keys(step)).toEqual(['talk.form.again.phone']);
    step = says(step, 'hmm');
    expect(keys(step)).toEqual(['talk.form.again.phone', 'talk.form.orType']);
    // Too long for its box: never cut.
    expect(keys(says(step, '00966501234567890'))).toContain('talk.form.tooLong');
  });

  it('leaves a tick box empty at "no", and asks again at anything else', () => {
    const at = { ...start().talk, at: 3, stage: 'ask' as const, pending: null };
    expect(keys(heard(at, 'maybe', HEARING))).toEqual(['talk.form.yesOrNo']);
    const no = heard(at, 'No', HEARING);
    expect(no.write).toBeUndefined();
    expect(no.talk.at).toBe(4);
  });

  it('confirms a choice that was not said in its own words', () => {
    const at = { ...start().talk, at: 4, stage: 'ask' as const, pending: null };
    const step = heard(at, 'I think Riyad maybe', HEARING);
    expect(step.write).toBeUndefined();
    expect(keys(heard(at, 'Paris', HEARING))).toEqual(['talk.form.notAChoice']);
    const second = heard(at, 'the second one', HEARING);
    expect(keys(second)).toEqual(['talk.form.didYouMean']);
    expect(says(second, 'yes').write?.set).toEqual({ city: 'Jeddah' });
  });

  it('takes the last answer back, also at the end', () => {
    let step = written(says(start(), 'yes'), { name: '' });
    step = says(step, 'undo');
    expect(step.restore).toEqual({ name: '' });
    expect(step.talk).toMatchObject({ at: 0, stage: 'ask', written: [] });
    // My details' value was just taken back: it is not pushed again.
    expect(keys(step)).toEqual(['talk.form.undone', 'talk.form.ask']);
    const end = ended(written(says(start(), 'yes'), { name: '' }).talk, 'en');
    expect(says(end, 'undo').restore).toEqual({ name: '' });
    expect(says(end, 'yes').write).toBeUndefined();
    expect(keys(says(start(), 'undo'))).toEqual(['talk.form.nothingToUndo']);
  });

  it('goes back, repeats and stops', () => {
    const second = written(says(start(), 'yes'), { name: '' });
    expect(says(second, 'go back').talk.at).toBe(0);
    expect(keys(says(second, 'say that again'))).toEqual(['talk.form.ask']);
    const stopped = says(second, 'stop');
    expect(stopped.talk.stage).toBe('over');
    expect(keys(stopped)).toEqual(['talk.form.doneOne', 'talk.form.left', 'talk.form.check']);
  });

  it('says why the form refused a value, and leaves a field it cannot write', () => {
    const writing = says(start(), 'yes');
    expect(refused(writing.talk, 'forms.rejected.range', 'en')).toMatchObject({ talk: { at: 0, stage: 'ask' }, say: [{ key: 'forms.rejected.range' }] });
    const left = refused(writing.talk, null, 'en');
    expect(left.talk.at).toBe(1);
    expect(left.talk.written).toEqual([]);
    // What is heard while a value is on its way decides nothing.
    expect(says(writing, 'no').say).toEqual([]);
  });

  it('listens for the languages the answer can be in', () => {
    const at = (index: number, stage: 'ask' | 'confirm' = 'ask') => ({ ...start().talk, at: index, stage, pending: null });
    // A name for an English label, asked in Arabic: either. A yes: Arabic only.
    expect(answersIn(at(0), 'ar')).toEqual(['ar', 'en']);
    expect(answersIn(at(0, 'confirm'), 'ar')).toEqual(['ar']);
    expect(answersIn(at(1), 'ar')).toEqual(['ar']);
    expect(answersIn(at(3), 'ar')).toEqual(['ar']);
    expect(answersIn(at(4), 'ar')).toEqual(['ar', 'en']);
    expect(answersIn(at(0), 'en')).toEqual(['en']);
  });

  it('says an ID from My details by its last four digits only', () => {
    const { questions, left } = read([field('id', 'text', box(100))], [line('National ID:', 50, 100)], { nationalId: '1023456789' });
    const step = begin(questions, left, 'en');
    const t = (key: keyof typeof en, params: Record<string, string | number> = {}) => Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key]);
    const aloud = spokenPieces(step.say, t as never, 'en').join(' ');
    expect(aloud).toContain('six seven eight, nine');
    expect(aloud).not.toMatch(/\d/);
    expect(step.say[1]?.params?.value).toBe('…6789');
    expect(says(step, 'yes').write?.set).toEqual({ id: '1023456789' });
  });
});

describe('what is said aloud', () => {
  const t = ((key: keyof typeof en, params: Record<string, string> = {}) => Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as never;
  it('gives an Arabic label its own voice inside an English question', () => {
    expect(spokenPieces([{ key: 'talk.form.ask', params: { label: 'رقم الجوال' } }], t, 'en')).toEqual(['What should I write for “', 'رقم الجوال']);
  });
});

describe('asking for the form to be filled in', () => {
  it.each(['fill in this form', 'Fill this form for me, please.', 'Help me fill out the form', 'can you fill it in', 'عبّ النموذج', 'عبّئ لي النموذج', 'ابغاك تعبي النموذج', 'املأ هذا النموذج', 'ساعدني في تعبئة النموذج'])('%s', (words) => expect(asksToFill(words)).toBe(true));
  it.each(['how do I fill in a form?', 'what does this form ask for', 'summarize this form', 'fill', 'complete the summary', 'كيف أعبئ النموذج', 'لخص النموذج', 'املأ وقتي'])('%s is a question for the chat', (words) => expect(asksToFill(words)).toBe(false));
});
