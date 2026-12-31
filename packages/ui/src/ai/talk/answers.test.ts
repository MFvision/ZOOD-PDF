import { describe, expect, it } from 'vitest';
import { amountSaid, choiceSaid, codeSaid, confirmation, daySaid, digitsSaid, emailSaid, isoOf, wholeIban, wordIn, withoutLead } from './answers';

const TODAY = new Date(2026, 11, 31);
const day = (words: string, hijri = false) => {
  const said = daySaid(words, TODAY, hijri);
  return said && isoOf(said);
};

describe('yes, no and words to the conversation', () => {
  it.each([
    ['Yes.', 'yes'], ['yeah', 'yes'], ["That's right.", 'yes'], ['نعم.', 'yes'], ['إيه صح', 'yes'], ['أيوه', 'yes'], ['صحيح', 'yes'],
    ['No.', 'no'], ["No, that's wrong.", 'no'], ['لا', 'no'], ['لا، غلط', 'no'], ['مو صحيح', 'no'],
    ['Skip it, please.', 'skip'], ["I don't know.", 'skip'], ['تخطّي', 'skip'], ['خلّه فاضي', 'skip'], ['ما أعرف', 'skip'],
    ['Go back.', 'back'], ['ارجع', 'back'], ['السؤال السابق', 'back'],
    ['Say that again?', 'repeat'], ['أعد السؤال', 'repeat'], ['مرة ثانية', 'repeat'],
    ['Stop.', 'stop'], ['خلاص', 'stop'], ['Undo that.', 'undo'], ['تراجع', 'undo'],
  ])('%s is %s', (words, word) => expect(wordIn(words)).toBe(word));

  it.each(['Stop Street 5', 'Yes Bank', 'Noah', 'لاما', 'next to the mosque', 'خلاص محمد', 'Right Way Trading'])('%s is an answer', (words) => expect(wordIn(words)).toBeNull());

  it('takes the right value after a no', () => {
    expect(confirmation("No, it's 0501234567.")).toEqual({ yes: false, instead: "it's 0501234567" });
    expect(confirmation('لا، سارة العلي')).toEqual({ yes: false, instead: 'سارة العلي' });
    expect(confirmation('Yes')).toEqual({ yes: true });
    expect(confirmation('Noura')).toBeNull();
    expect(confirmation('maybe')).toBeNull();
  });
});

describe('what comes before an answer', () => {
  it.each([
    ['My name is Sara Al-Ali.', 'Sara Al-Ali'], ["It's Riyadh", 'Riyadh'], ['my job title is Engineer', 'Engineer'], ['I live in Jeddah', 'Jeddah'],
    ['اسمي سارة العلي', 'سارة العلي'], ['اسمي الكامل هو سارة العلي', 'سارة العلي'], ['أنا سارة', 'سارة'], ['Sara', 'Sara'], ['It is', 'It is'],
  ])('%s → %s', (words, answer) => expect(withoutLead(words)).toBe(answer));
});

describe('numbers', () => {
  it.each([
    ['0501234567', '0501234567'], ['050 123 4567.', '0501234567'], ['050-123-4567', '0501234567'], ['+966 50 123 4567', '+966501234567'],
    ['zero five zero one two three four five six seven', '0501234567'], ['oh five oh, double one, triple two', '05011222'],
    ['zero five five twenty three forty five sixty seven', '055234567'], ['plus nine six six five zero', '+96650'],
    ['one zero two three four five six seven eight nine', '1023456789'], ['my number is 1023456789', '1023456789'],
    ['twelve thousand three hundred and forty five', '12345'], ['nineteen ninety', '1990'],
    ['٠٥٠١٢٣٤٥٦٧', '0501234567'], ['صفر خمسة خمسة واحد اثنين ثلاثة أربعة', '0551234'],
    ['صفر خمسة خمسة ثلاثة وعشرين خمسة وأربعين', '0552345'], ['خمسة عشر', '15'], ['خمسة عشرين', '520'], ['رقم جوالي صفر خمسة', '05'],
    ['ثلاثمية وخمسة وعشرين', '325'], ['زائد تسعة ستة ستة', '+966'], ['ألف وتسعمية وتسعين', '1990'], ['ألفين وستة وعشرين', '2026'],
  ])('%s → %s', (words, digits) => expect(digitsSaid(withoutLead(words))).toBe(digits));

  it.each(['Riyadh', 'zero five maybe', '', 'سارة', '05o1x'])('%s is no number', (words) => expect(digitsSaid(words)).toBeNull());

  it.each([
    ['1,500 riyals', '1500'], ['twelve hundred and fifty', '1250'], ['12.5', '12.5'], ['twelve point five', '12.5'], ['two thousand five hundred', '2500'],
    ['ألف وخمسمية ريال', '1500'], ['خمسة وثلاثين', '35'], ['three hundred', '300'], ['34 years old', '34'],
  ])('%s is the amount %s', (words, amount) => expect(amountSaid(words)).toBe(amount));
  it('takes two numbers for no amount', () => expect(amountSaid('five six')).toBeNull());

  it.each([
    ['SA44 2000 0001 2345 6789 1234', 'SA4420000001234567891234'], ['s a four four two zero', 'SA4420'], ['A 1 2 3 4 5 6 7', 'A1234567'], ['إس أي أربعة أربعة', 'SA44'],
  ])('%s is the code %s', (words, code) => expect(codeSaid(words)).toBe(code));
});

describe('e-mail addresses', () => {
  it.each([
    ['sara.ali@example.com.', 'sara.ali@example.com'], ['sara dot ali at gmail dot com', 'sara.ali@gmail.com'], ['my email is Sara at example dot com dot sa', 'sara@example.com.sa'],
    ['sara underscore 22 at hotmail dot com', 'sara_22@hotmail.com'], ['sara آت جيميل نقطة كوم', 'sara@gmail.com'], ['s a r a at example dot com', 'sara@example.com'],
  ])('%s → %s', (words, email) => expect(emailSaid(words)).toBe(email));
  it.each(['sara gmail', 'سارة آت جيميل دوت كوم', 'at dot com', 'sara at gmail'])('%s is asked again', (words) => expect(emailSaid(words)).toBeNull());
});

describe('dates', () => {
  it.each([
    ['7 March 1990', '1990-03-07'], ['March 7th, 1990', '1990-03-07'], ['the seventh of March nineteen ninety', '1990-03-07'], ['twenty first of June two thousand five', '2005-06-21'],
    ['7/3/1990', '1990-03-07'], ['3/25/1990', '1990-03-25'], ['1990-03-07', '1990-03-07'], ['seven three nineteen ninety', '1990-03-07'], ['5 May 90', '1990-05-05'],
    ['٧ مارس ١٩٩٠', '1990-03-07'], ['سبعة مارس ألف وتسعمية وتسعين', '1990-03-07'], ['7 شهر 3 سنة 1990', '1990-03-07'], ['واحد وعشرين يونيو ألفين وخمسة', '2005-06-21'],
    ['today', '2026-12-31'], ['اليوم', '2026-12-31'], ['tomorrow', '2027-01-01'], ['twenty twenty six', null],
    ['31 February 1990', null], ['March 1990', null], ['7 March', null], ['Riyadh', null], ['7 3', null],
  ])('%s → %s', (words, iso) => expect(day(words)).toBe(iso));

  it('reads a Hijri date only where one is asked for', () => {
    expect(day('15 رمضان 1410', true)).toBe('1410-09-15');
    expect(day('5/2/1448', true)).toBe('1448-02-05');
    expect(day('خمسة صفر 1448', true)).toBe('1448-02-05');
    expect(day('15 رمضان 1410')).toBeNull();
    expect(day('5/2/1448')).toBeNull();
  });
});

describe('one of a list', () => {
  const cities = ['Riyadh', 'Jeddah', 'Dammam', 'Al Khobar'];
  it.each([
    ['Riyadh.', 0, true], ['الرياض', 0, true], ["It's Jeddah", 1, true], ['I think Dammam please', 2, false], ['Khobar', 3, false], ['the second one', 1, false], ['number three', 2, false], ['Riyad', 0, false], ['the last one', 3, false],
  ])('%s', (words, at, sure) => expect(choiceSaid(words, cities)).toEqual({ at, sure }));
  it('answers nothing when two fit, or none', () => {
    expect(choiceSaid('Al', ['Al Khobar', 'Al Ahsa'])).toBeNull();
    expect(choiceSaid('Paris', cities)).toBeNull();
    expect(choiceSaid('', cities)).toBeNull();
  });
  it('tells male from female, and reads numbers', () => {
    expect(choiceSaid('male', ['Male', 'Female'])).toEqual({ at: 0, sure: true });
    expect(choiceSaid('ذكر', ['Male', 'Female'])).toEqual({ at: 0, sure: true });
    expect(choiceSaid('أنثى', ['ذكر', 'أنثى'])).toEqual({ at: 1, sure: true });
    expect(choiceSaid('five', ['3', '4', '5'])).toEqual({ at: 2, sure: true });
    expect(choiceSaid('نعم', ['Yes', 'No'])).toEqual({ at: 0, sure: true });
  });
});

/** Said to the real hearing model (Qwen3-ASR 1.7B, 2026-12-31) and written down as it heard them: digits by real speakers, the rest by a synthetic voice. */
describe('what the hearing model really writes', () => {
  it.each([
    ['أربعة خمسة اثنان ثمانية تسعة ثلاثة اثنان اثنان صفر ثمانية', '4528932208'],
    ['واحد ستة واحد ستة ثمانية ستة تسعة واحد واحد ثمانية', '1616869118'],
    ['It is o five five nine eight seven six five four three.', '0559876543'],
    // "صفر" cut short: asked again, never guessed.
    ['صف ثمانية تسعة اثنان أربعة أربعة أربعة ثمانية ثمانية خمسة.', null],
  ])('%s', (heard, digits) => expect(digitsSaid(heard)).toBe(digits));
  it.each([
    ['Twelve thousand five hundred reels.', '12500'],
    ['اثنا عشر ألفا وخمسمائة ريال.', '12500'],
  ])('%s', (heard, amount) => expect(amountSaid(heard)).toBe(amount));
  it('asks about a choice heard a little wrong, and is never sure of it', () => {
    expect(choiceSaid('Riad, please.', ['Riyadh', 'Jeddah', 'Dammam'])).toEqual({ at: 0, sure: false });
    expect(choiceSaid('أثنين.', ['الرياض', 'جدة', 'الدمام'])).toEqual({ at: 1, sure: false });
    expect(choiceSaid('Paris', ['Riyadh', 'Jeddah', 'Dammam'])).toBeNull();
  });
  it('takes neither a yes nor a no from words that are neither', () => {
    for (const heard of ['نام', 'دف.', 'لأ валют.', 'بالفعل.', 'Perfect.', 'La.', 'Nam.', 'ألو.', '']) expect(confirmation(heard)).toBeNull();
    expect(confirmation('No, that is wrong.')).toEqual({ yes: false, instead: '' });
  });
});

it('knows a whole IBAN from one with a digit missed or misheard', () => {
  expect(wholeIban('SA0380000000608010167519')).toBe(true);
  expect(wholeIban('GB82WEST12345698765432')).toBe(true);
  for (const wrong of ['S03800000608010167519', 'SA038000000060801016751', 'SA0380000000608010167518', 'SA0308000000608010167519', '']) expect(wholeIban(wrong)).toBe(false);
});
