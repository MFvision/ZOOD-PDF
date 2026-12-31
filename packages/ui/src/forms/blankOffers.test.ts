import { describe, expect, it } from 'vitest';
import { newProfile, withValue } from '../ai/profile/wallet';
import type { Target } from '../ai/profile/wallet';
import { boxOf, offersFor, turnedBack } from './blankOffers';
import type { PageWord } from './blankOffers';
import type { PageRect, Proposal } from './formTypes';

const MINE: [Target, string][] = [
  ['nameAr', 'سارة العتيبي'],
  ['nameEn', 'Sara Alotaibi'],
  ['phone', '0501234567'],
  ['email', 'sara@example.sa'],
  ['nationalId', '1023456789'],
  ['birthDate', '1990-03-07'],
];
const me = MINE.reduce((profile, [target, value]) => withValue(profile, target, value), newProfile('Me'));

/** A page as rows of words and places: a string is words, a string in an array is the label of a place after it. */
type Cell = string | [label: string, more?: Partial<Proposal>];
function page(rows: Cell[][]): { places: Proposal[]; words: PageWord[] } {
  const places: Proposal[] = [];
  const words: PageWord[] = [];
  rows.forEach((cells, row) => {
    const top = 40 + row * 30;
    cells.forEach((cell, column) => {
      const rtl = /[؀-ۿ]/.test(typeof cell === 'string' ? cell : cell[0]);
      // Read from the right in Arabic: the first cell is the rightmost.
      const left = rtl ? 400 - column * 180 : 40 + column * 180;
      const text = typeof cell === 'string' ? cell : cell[0];
      let x = rtl ? left + 170 : left;
      for (const word of text.split(' ')) {
        const wide = word.length * 5;
        const bbox: PageRect = rtl ? [x - wide, top, x, top + 12] : [x, top, x + wide, top + 12];
        words.push({ text: word, bbox });
        x += rtl ? -(wide + 4) : wide + 4;
      }
      if (typeof cell === 'string') return;
      const rect: PageRect = rtl ? [left, top, x - 4, top + 15] : [x + 4, top, left + 170, top + 15];
      places.push({ id: `p${places.length + 1}`, page: 0, kind: 'text', name: text, tooltip: text, rect, rtl, source: 'line', pattern: null, named: true, ...cell[1] });
    });
  });
  return { places, words };
}

/** What is offered, by label: the value, with a "?" where the person is asked. */
function offered(rows: Cell[][]): Record<string, string> {
  const { places, words } = page(rows);
  const offers = offersFor(places, () => [words], me, {});
  return Object.fromEntries(places.flatMap((place) => (offers.has(place.id) ? [[place.tooltip, `${offers.get(place.id)!.value}${offers.get(place.id)!.sure ? '' : '?'}`]] : [])));
}

describe('what My details offers for the places of a scanned form', () => {
  it("the person's own, in Arabic and English", () => {
    expect(offered([['استمارة تسجيل'], [['الاسم الكامل:']], [['رقم الجوال:'], ['تاريخ الميلاد:', { kind: 'date', pattern: 'dd/mm/yyyy' }]], [['ملاحظات:']]])).toEqual({
      'الاسم الكامل:': 'سارة العتيبي',
      'رقم الجوال:': '0501234567',
      'تاريخ الميلاد:': '07/03/1990',
    });
    expect(offered([['Course registration'], [['Full name:'], ['Mobile:']]])).toEqual({ 'Full name:': 'Sara Alotaibi', 'Mobile:': '0501234567' });
  });
  it('nothing under a heading that names somebody else, and again after the next heading', () => {
    expect(offered([[['Email:']], ['In an emergency we call'], [['Name'], ['Relationship'], ['Telephone']], ['About you'], [['ID number:']]])).toEqual({
      'Email:': 'sara@example.sa',
      'ID number:': '1023456789',
    });
    expect(offered([[['الاسم:']], ['بيانات ولي الأمر'], [['الاسم الكامل:']], [['رقم الجوال:']]])).toEqual({ 'الاسم:': 'سارة العتيبي' });
  });
  it("on one line after a manager's name, the phone is the manager's; on the lines below it is asked", () => {
    expect(offered([[['اسم المدير المباشر:'], ['رقم الجوال:']], [['البريد الإلكتروني:']]])).toEqual({ 'البريد الإلكتروني:': 'sara@example.sa?' });
  });
  it('a label with a word it does not know is left empty', () => {
    expect(offered([[["Fathcr's mobile:"]]])).toEqual({});
  });
  it('a label that stands there twice is asked each time; a second place for the same detail is asked', () => {
    const { places, words } = page([[['Name:']], [['Name:']]]);
    expect([...offersFor(places, () => [words], me, {}).values()].map((offer) => offer.sure)).toEqual([false, false]);
    expect(offered([[['Full name:']], [['Name:']]])).toEqual({ 'Full name:': 'Sara Alotaibi', 'Name:': 'Sara Alotaibi?' });
  });
  it("a student's name is asked where a guardian signs, and is the student's own elsewhere", () => {
    expect(offered([[['اسم الطالب']], ['سبب الخروج'], [['ولي الأمر']]])).toEqual({ 'اسم الطالب': 'سارة العتيبي?' });
    expect(offered([[['Student name']], ['Signed by a parent or guardian']])).toEqual({ 'Student name': 'Sara Alotaibi?' });
    expect(offered([[['اسم الطالب']], [['رقم الجوال']]])).toEqual({ 'اسم الطالب': 'سارة العتيبي', 'رقم الجوال': '0501234567' });
  });
  it('under a heading about somebody ZOOD does not know, the values are asked, not ticked', () => {
    expect(offered([['بيانات القرطاس'], [['رقم الجوال']]])).toEqual({ 'رقم الجوال': '0501234567?' });
    expect(offered([['Zorgle details'], [['Mobile']]])).toEqual({ Mobile: '0501234567?' });
    expect(offered([['Second applicant'], [['Mobile']]])).toEqual({});
    expect(offered([['Contact details'], [['Mobile']]])).toEqual({ Mobile: '0501234567' });
    expect(offered([['البيانات الشخصية'], [['رقم الجوال']]])).toEqual({ 'رقم الجوال': '0501234567' });
  });
  it('a place with no words beside it, a tick box, a signature and a plain date are left empty', () => {
    expect(offered([[['Name', { named: false }]], [['Email', { kind: 'checkbox' }]], [['Name of signatory', { kind: 'signature' }]], [['Date', { kind: 'date' }]]])).toEqual({});
  });
  it('a Hijri date is not given a Gregorian one', () => {
    expect(offered([[['تاريخ الميلاد:', { kind: 'hijri', pattern: 'dd/mm/yyyy هـ' }]]])).toEqual({});
  });
  it('letter boxes: a date is its digits, and a number too long for them is not ticked', () => {
    expect(boxOf({ kind: 'date', pattern: 'dd/mm/yyyy', comb: 8 })).toEqual({ maxLength: 8, datePattern: 'ddmmyyyy' });
    expect(offered([[['Date of birth', { kind: 'date', comb: 8 }]], [['Mobile', { comb: 6 }]]])).toEqual({ 'Date of birth': '07031990', Mobile: '0501234567?' });
  });
  it('words read off a crooked scan are put back where they stand on it', () => {
    const size = { width: 600, height: 800 };
    const [word] = turnedBack([{ text: 'x', bbox: [595, 395, 605, 405] }], 2, size);
    // The page leans counter-clockwise: what is level at the right edge stands higher on the scan.
    expect((word!.bbox[1] + word!.bbox[3]) / 2).toBeCloseTo(400 - 300 * Math.sin(Math.PI / 90), 1);
  });
});
