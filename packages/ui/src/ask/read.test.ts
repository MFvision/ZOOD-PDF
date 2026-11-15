import { describe, expect, it } from 'vitest';
import { littleArabic, mergeReadings, rowsOf, rowsToText, wordsToText } from './read';

const word = (text: string, x: number, y: number, confidence = 90) => ({
  text,
  bbox: [x, y, x + 40, y + 12] as [number, number, number, number],
  confidence,
});
type Said = string | [string, number];
/** Words on the line at `y`, each as sure as said (90 unless said). */
const line = (y: number, texts: readonly Said[]) =>
  texts.map((one, k) => (typeof one === 'string' ? word(one, k * 50, y) : word(one[0], k * 50, y, one[1])));
const row = (texts: readonly Said[]) => rowsOf(line(0, texts))[0]!;

describe("the window's words", () => {
  it('breaks lines where a word starts lower down', () => {
    expect(
      wordsToText([
        word('Hi ', 0, 0),
        word('Sara', 50, 1),
        word('Can ', 0, 20),
        word('you', 50, 20),
        word('~', 90, 20, 10),
      ]),
    ).toBe('Hi Sara\nCan you');
  });

  it('puts words into rows, whichever way the rows were read', () => {
    const rows = rowsOf([...line(40, ['Thanks,', 'Sara']), ...line(0, ['Hi ', 'Mohammed,']), word('~', 90, 0, 10)]);
    expect(rows.map((one) => one.words.map((w) => w.text.trim()))).toEqual([
      ['Thanks,', 'Sara'],
      ['Hi', 'Mohammed,'],
    ]);
    expect(rowsToText(rows)).toBe('Thanks, Sara\nHi Mohammed,');
  });

  it('tells a row with little Arabic from an Arabic one', () => {
    // «Hi Mohammed,» as Arabic with English read it on GitHub's machine: sure of its digits.
    expect(littleArabic(row(['1008106٠', 'Hi']))).toBe(true);
    expect(littleArabic(row(['27', '©', 'will', '20431', '101/0166', '10/096107', '6017111117', 'ل01لا', 'Could']))).toBe(true);
    // One Arabic letter alone, or letters among digits, are English taken for Arabic (as another machine read the same mail).
    expect(littleArabic(row(['0م', '5818', 'From:']))).toBe(true);
    expect(littleArabic(row(['Mohammed,', 'أ']))).toBe(true);
    // So are Arabic letters Tesseract was not sure of («Email for alerts» came out as this).
    expect(littleArabic(row([['كتعلة', 32], ['101١', 64], ['اتقدوع', 50]]))).toBe(true);
    expect(littleArabic(row(['متى', 'سيتم', 'دفع', 'الفاتورة', '20431؟']))).toBe(false);
    expect(littleArabic(row(['مرحبًا', 'محمد،']))).toBe(false);
    expect(littleArabic(row(['في', '2026']))).toBe(false);
    // An Arabic line with a name in English in it stays Arabic.
    expect(littleArabic(row(['من:', 'Sara', 'Ahmed', 'إلى', 'محمد']))).toBe(false);
  });

  // A line of the window as its two readings: `seen` is what stands in it from the left, as the first reading
  // had each word (it goes through a line from the right) and as the English reading had it.
  const both = (y: number, seen: readonly [Said, Said][]) => ({
    first: seen.map(([mine], k) => (typeof mine === 'string' ? word(mine, k * 50, y) : word(mine[0], k * 50, y, mine[1]))).reverse(),
    second: seen.map(([, theirs], k) => (typeof theirs === 'string' ? word(theirs, k * 50, y) : word(theirs[0], k * 50, y, theirs[1]))),
  });
  const merged = (lines: readonly { first: ReturnType<typeof word>[]; second: ReturnType<typeof word>[] }[]) =>
    rowsToText(
      mergeReadings(
        lines.flatMap((one) => one.first),
        lines.flatMap((one) => one.second),
      ),
    );

  it('reads an English window in English, each line from the left', () => {
    // An English mail, as GitHub's machine read it the first time: its English taken for digits it was sure of.
    expect(
      merged([
        both(0, [['From:', 'From:'], ['58318', 'Sara'], ['80', 'Ahmed']]),
        both(40, [['Hi', 'Hi'], ['1008106٠', 'Mohammed,']]),
        both(80, [['Could', 'Could'], ['ل01لا', 'you'], ['6017111117', 'confirm'], ['10/096107', 'when'], ['101/0166', 'invoice'], ['20431', '20431'], ['will', 'will'], [['©', 20], 'be'], ['27', 'paid?']]),
        both(120, [['Thanks,', 'Thanks,'], ['38', 'Sara']]),
      ]),
    ).toBe('From: Sara Ahmed\nHi Mohammed,\nCould you confirm when invoice 20431 will be paid?\nThanks, Sara');
  });

  it('keeps Arabic words as the first reading had them, and takes the English ones among them', () => {
    expect(
      merged([
        // A title in both languages: «Outlook - الوارد» as it stands from the left.
        both(0, [[['0610000', 59], ['Outlook', 92]], ['-', ['-', 81]], [['الوارد', 91], ['5,lgll', 11]]]),
        // Arabic lines: what English makes of them is never as sure as the Arabic, even where the Arabic was read badly.
        both(40, [['الخميس؟', ['Somsanll', 0]], ['يوم', ['pgs', 40]], ['تسليمه', ['Jus', 69]], ['يمكنكم', ['aS', 71]], ['هل', ['Jo', 46]]]),
        both(80, [[['الشكرء', 27], ['Sil', 39]], [['مع', 41], ['go', 58]]]),
        // A dim Arabic word and English that is a little surer of what it made of it: not sure enough to take an Arabic word's place.
        both(120, [[['المحترمين', 63], ['coolant', 70]], ['السادة', ['sinall', 9]]]),
        // A name the English reading is sure of, where the Arabic stands and is surer: the Arabic stays.
        both(160, [['أحمد', ['Ahmed', 85]], ['سارة', ['Sara', 85]], ['من:', ['From:', 85]]]),
      ]),
    ).toBe('الوارد - Outlook\nهل يمكنكم تسليمه يوم الخميس؟\nمع الشكرء\nالسادة المحترمين\nمن: سارة أحمد');
  });

  it('takes each place from the reading that was surer of it', () => {
    expect(
      merged([
        // A settings window: its title read right the first time, where the English reading took an icon and a word for «El».
        both(0, [[['Account', 96], ['El', 94]], ['settings', 'settings'], ['-', '-'], ['Company', 'Company']]),
        both(40, [[['0130', 80], ['07:30', 96]]]),
        // English taken for Arabic letters: the English reading is very sure, the first one was not.
        both(80, [[['كتعلة', 32], 'Email'], [['101١', 64], 'for'], [['اتقدوع', 50], 'alerts']]),
        both(120, [[['عازع', 78], ['File', 95]], [['آه', 92], ['of', 96]]]),
        both(160, [[['20431', 93], ['20437', 85]], ['SAR', 'SAR']]),
        // A toolbar's word the English reading was less sure of than the first was of its digits stays as it was.
        both(200, [['Print', 'Print'], [['2000', 85], ['Zoom', 76]]]),
      ]),
    ).toBe('Account settings - Company\n07:30\nEmail for alerts\nFile of\n20431 SAR\nPrint 2000');
  });

  it('drops a mark the first reading put beside a word both readings have', () => {
    // A toolbar's «Formulas … Review» with an icon by each, which the first reading took for Arabic letters.
    const first = [word('Review', 100, 0, 95), word('يع', 118, 0, 33), word('كا', 45, 0, 50), word('Formulas', 50, 0, 96)];
    const second = [word('Formulas', 50, 0, 95), word('Review', 100, 0, 95)];
    expect(rowsToText(mergeReadings(first, second))).toBe('Formulas Review');
    // A word the English reading is not sure of removes nothing.
    expect(rowsToText(mergeReadings(first, [word('Formulas', 50, 0, 70), word('Review', 100, 0, 95)]))).toBe('كا Formulas Review');
  });

  it('adds what only the English reading found: words and numbers, not an icon read as two letters', () => {
    const mail = both(40, [['محمد', ['glu', 35]], ['مرحبًا', ['dla', 41]]]);
    const second = [...line(0, [['El', 94]]), ...mail.second, ...line(80, ['Sent', 'from', 'Outlook']), ...line(120, ['Send']), ...line(160, [['Jl', 33]]), ...line(200, ['1'])];
    expect(rowsToText(mergeReadings(mail.first, second))).toBe('مرحبًا محمد\nSent from Outlook\nSend\n1');
    // With nothing found in English, the first reading as it was.
    expect(rowsToText(mergeReadings(mail.first, []))).toBe('مرحبًا محمد');
  });

  // What the English reading makes of an Arabic word: nothing it is sure of.
  const lost: Said = ['Jo', 40];

  it('reads an Arabic line from the right, and the English in it from the left', () => {
    expect(
      merged([
        // As they stand in the window from the left: «العميل إلى Sales Report 2026 إرسال تم».
        both(0, [['العميل', lost], ['إلى', lost], ['Sales', 'Sales'], ['Report', 'Report'], ['2026', '2026'], ['إرسال', lost], ['تم', lost]]),
        // Numbers alone stand in the line's own order.
        both(40, [['ريال', lost], ['4,600', '4,600'], ['20431', '20431'], ['رقم', lost], ['الفاتورة', lost]]),
        // A heading with more English than Arabic, which starts at the right in a window of Arabic lines.
        both(80, [['Sara', 'Sara'], ['-', '-'], ['Ahmed', 'Ahmed'], ['من:', lost]]),
        // Half and half, in a window of Arabic lines.
        both(120, [['Outlook', 'Outlook'], ['-', '-'], ['الوارد', lost]]),
        both(160, [['Outlook', 'Outlook']]),
      ]),
    ).toBe('تم إرسال Sales Report 2026 إلى العميل\nالفاتورة رقم 20431 4,600 ريال\nمن: Sara - Ahmed\nالوارد - Outlook\nOutlook');
  });

  it('reads an English line from the left, and the Arabic in it from the right', () => {
    expect(
      merged([
        both(0, [['Invoice', 'Invoice'], ['20431', '20431'], ['for', 'for'], ['النور', lost], ['شركة', lost], ['is', 'is'], ['due', 'due']]),
        // Half and half, or starting at the right with Arabic, in a window of English lines.
        both(40, [['Paid', 'Paid'], ['to', 'to'], ['أحمد', lost], ['و', ['g', 20]], ['سارة', lost]]),
        both(80, [['Thanks,', 'Thanks,'], ['Sara', 'Sara']]),
        both(120, [['Sent', 'Sent'], ['from', 'from'], ['Outlook', 'Outlook']]),
      ]),
    ).toBe('Invoice 20431 for شركة النور is due\nPaid to سارة و أحمد\nThanks, Sara\nSent from Outlook');
  });
});
