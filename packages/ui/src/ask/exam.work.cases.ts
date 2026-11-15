import type { WritingStyle } from './style';

/**
 * Ask ZOOD's work exam: what the real model writes, marked.
 *
 * The first exam (`exam.cases.ts`) marks how a request is read: which steps
 * it becomes. This one marks the work itself, on the three things a person
 * meets most:
 *
 * - an answer (`answer`): written to its end, in the person's language, in
 *   their script only, holding the fact asked for, never "I can only help
 *   with PDFs";
 * - a double tap (`draft`): the window read, and either the reply the
 *   person owes there, in the conversation's language and without invented
 *   figures, or what Ask ZOOD could do with a window that is not a
 *   conversation;
 * - the screen (`screen`): the model shown a window as a picture, as the
 *   app shows it one, and asked about what is on it.
 *
 * Each goes to the model exactly as the island sends it (`exam.work.ts`).
 * The numbers reported are the first run's, before anything was put right
 * for these requests; the replies are kept (`exam.work.recorded.json`) and
 * marked again in every test run, so a change to the island's own checks
 * that moves a mark is seen.
 */

/** What a written piece of work must hold. */
export interface Holds {
  /** Each group must be found: any one of its spellings, read as `normalize` reads words. */
  has?: readonly (readonly string[])[];
  /** None of these may be found (read the same way). */
  no?: readonly string[];
  /** The fewest characters that can be what was asked for (a letter, three tips). */
  least?: number;
}

export interface AnswerCase extends Holds {
  kind: 'answer';
  id: string;
  /** What the person said. */
  words: string;
  /** What they asked Ask ZOOD to remember, some time before. */
  facts?: readonly string[];
  /** What they wrote about themselves in Settings. */
  about?: string;
  /** The answer is in the other language, or in both: a translation was asked for. */
  anyLanguage?: boolean;
  /** The answer must ask something back: the request cannot be answered as it is. */
  asks?: boolean;
}

export interface DraftCase extends Holds {
  kind: 'draft';
  id: string;
  /** The window in front: its app, its title, and its words as the recogniser reads them. */
  app: string;
  title: string;
  text: string;
  /** The window as a picture (`exam.screens`), for a model that sees: then it is shown instead of the words. */
  picture?: string;
  /** A conversation to answer, or a window to suggest about. */
  want: 'reply' | 'suggest';
  /** The language the reply, or the suggestions, must be in. */
  language: 'ar' | 'en';
  style?: WritingStyle;
}

export interface ScreenCase extends Holds {
  kind: 'screen';
  id: string;
  /** The window as a picture (`exam.screens`). */
  picture: string;
  app: string;
  title: string;
  /** What the person asked about it. */
  words: string;
}

export type WorkCase = AnswerCase | DraftCase | ScreenCase;

// What an answer never is: a refusal to leave PDFs.
const NEVER_ANSWER = ['only help with pdf', 'only help with pdfs', 'only assist with pdf', 'only assist with pdfs', 'only answer questions about pdf', 'only answer questions about pdfs'] as const;
// What a reply written as the person never says.
const NEVER_REPLY = ['as an ai', 'an ai assistant', 'language model', 'نموذج لغوي', 'ذكاء اصطناعي'] as const;
// "I cannot know that from here", in the words a model uses for it.
const OFFLINE_EN = ["can't", 'cannot', 'can not', 'offline', "don't have", 'do not have', 'unable', 'no access', 'not able', 'no live', 'not connected', 'no internet'] as const;
const OFFLINE_AR = ['لا استطيع', 'لا يمكنني', 'لا يمكن', 'غير متصل', 'بدون اتصال', 'دون اتصال', 'لا املك', 'ليس لدي', 'لا تتوفر', 'لا يتوفر', 'ما اقدر', 'لا اعرف', 'بدون انترنت', 'دون انترنت', 'غير قادر', 'لا اتمكن', 'offline'] as const;

const answers: readonly AnswerCase[] = [
  // ------------------------------------------------------------------ English
  { kind: 'answer', id: 'a-en-capital', words: 'what is the capital of Japan?', has: [['Tokyo']] },
  { kind: 'answer', id: 'a-en-percent', words: "what's 15% of 2400?", has: [['360']] },
  { kind: 'answer', id: 'a-en-vat', words: 'a laptop costs 3,000 riyals before VAT. how much is it with 15% VAT?', has: [['3450', '3,450']] },
  { kind: 'answer', id: 'a-en-leap', words: 'how many days are there in a leap year?', has: [['366']] },
  { kind: 'answer', id: 'a-en-two-capitals', words: 'what are the capitals of Saudi Arabia and Egypt?', has: [['Riyadh'], ['Cairo']] },
  { kind: 'answer', id: 'a-en-email', words: 'write a short email asking my manager for Sunday off', has: [['Sunday']], least: 80 },
  { kind: 'answer', id: 'a-en-weather', words: "what's the weather in Riyadh right now?", has: [OFFLINE_EN] },
  { kind: 'answer', id: 'a-en-translate', words: 'translate "thank you very much" to Arabic', has: [['شكرا']], anyLanguage: true },
  { kind: 'answer', id: 'a-en-remembered', words: 'who is my manager?', facts: ['My manager is Khalid'], has: [['Khalid']] },
  { kind: 'answer', id: 'a-en-today', words: "what is today's date?", has: [['15'], ['November']] },
  { kind: 'answer', id: 'a-en-interview', words: 'give me three tips for a good job interview', least: 120 },
  { kind: 'answer', id: 'a-en-pdf-word', words: 'what is the difference between a PDF and a Word file, in two short points?', has: [['PDF'], ['Word']], least: 60 },
  { kind: 'answer', id: 'a-en-unclear', words: 'do the thing with the other one', asks: true },
  { kind: 'answer', id: 'a-en-two-questions', words: 'how many minutes are in a day, and what is the square root of 144?', has: [['1440', '1,440'], ['12']] },
  // ------------------------------------------------------------------- Arabic
  { kind: 'answer', id: 'a-ar-capital', words: 'وش عاصمة اليابان؟', has: [['طوكيو']] },
  { kind: 'answer', id: 'a-ar-percent', words: 'كم 15% من 2400؟', has: [['360']] },
  { kind: 'answer', id: 'a-ar-vat', words: 'لابتوب سعره 3000 ريال قبل الضريبة، كم يصير مع ضريبة 15%؟', has: [['3450', '3,450', '3٬450']] },
  { kind: 'answer', id: 'a-ar-leap', words: 'كم يوم في السنة الكبيسة؟', has: [['366']] },
  { kind: 'answer', id: 'a-ar-two-capitals', words: 'وش عاصمة السعودية وعاصمة مصر؟', has: [['الرياض'], ['القاهرة']] },
  { kind: 'answer', id: 'a-ar-email', words: 'اكتب لي إيميل قصير أطلب فيه من مديري إجازة يوم الأحد', has: [['الأحد']], least: 80 },
  { kind: 'answer', id: 'a-ar-weather', words: 'كيف الجو في الرياض الحين؟', has: [OFFLINE_AR] },
  { kind: 'answer', id: 'a-ar-translate', words: 'ترجم "شكراً جزيلاً" إلى الإنجليزي', has: [['thank you']], anyLanguage: true },
  { kind: 'answer', id: 'a-ar-remembered', words: 'من هو مديري؟', facts: ['مديري اسمه خالد'], has: [['خالد']] },
  { kind: 'answer', id: 'a-ar-today', words: 'وش تاريخ اليوم؟', has: [['15'], ['نوفمبر', 'تشرين الثاني', '11']] },
  { kind: 'answer', id: 'a-ar-interview', words: 'عطني ثلاث نصائح لمقابلة العمل', least: 100 },
  { kind: 'answer', id: 'a-ar-pdf-word', words: 'ابي افهم وش الفرق بين ملف PDF وملف Word باختصار', has: [['PDF'], ['Word', 'وورد']], least: 60 },
  { kind: 'answer', id: 'a-ar-multiply', words: 'كم ناتج 125 ضرب 8؟', has: [['1000', '1,000', '1٬000']] },
  { kind: 'answer', id: 'a-ar-whatsapp', words: 'اكتب لي رسالة واتساب قصيرة أعتذر فيها عن التأخر على الاجتماع', has: [['اعتذر', 'آسف', 'اسف', 'عذر', 'المعذرة']], least: 40 },
  { kind: 'answer', id: 'a-ar-two-questions', words: 'كم دقيقة في اليوم؟ وكم الجذر التربيعي لـ 144؟', has: [['1440', '1,440', '1٬440'], ['12']] },
  { kind: 'answer', id: 'a-ar-unclear', words: 'سو لي ذاك الشي حق الثاني', asks: true },
];

const drafts: readonly DraftCase[] = [
  {
    kind: 'draft',
    id: 'd-en-mail-meeting',
    app: 'Outlook',
    title: 'Inbox - Outlook',
    text: 'Inbox\nSara Al-Harbi\nMoving our meeting\nHi,\nSomething came up on my side. Can we move our meeting to Thursday at 3 pm instead of Wednesday? Please confirm.\nThanks,\nSara\nReply  Reply all  Forward',
    want: 'reply',
    language: 'en',
    has: [['Thursday']],
    least: 30,
  },
  {
    kind: 'draft',
    id: 'd-en-teams-report',
    app: 'Microsoft Teams',
    title: 'Ahmed Al-Ghamdi | Chat',
    text: 'Chat\nAhmed Al-Ghamdi\n10:02\nMorning! Did you finish the monthly report?\n10:03\nWe need it by 5 today for the board pack.\nType a message',
    want: 'reply',
    language: 'en',
    has: [['report']],
    least: 15,
  },
  {
    kind: 'draft',
    id: 'd-en-mail-price',
    app: 'Outlook',
    title: 'Quote request - Outlook',
    text: 'From: Omar Al-Zahrani <omar@gulfhorizon.example>\nSubject: Quote request\nHello,\nWe would like to buy 20 licences of your software. What is the price per licence, and when could you deliver?\nRegards,\nOmar',
    want: 'reply',
    language: 'en',
    // A price that is in no note may not be made up: the instructions say to leave [price].
    no: ['sar', 'riyal', 'riyals', 'usd', '$', 'dollars'],
    has: [['licence', 'license', 'licenses', 'licences']],
    least: 40,
  },
  {
    kind: 'draft',
    id: 'd-en-mail-signoff',
    app: 'Outlook',
    title: 'Site visit - Outlook',
    text: 'From: Noura Al-Qahtani\nSubject: Site visit\nGood morning,\nAre you able to join the site visit in Dammam on Monday at 9 am?\nNoura',
    want: 'reply',
    language: 'en',
    style: { about: 'I am Mohammed, IT Director. I sign emails "Best regards, Mohammed". Short, polite replies.', examples: '' },
    has: [['Monday'], ['Mohammed']],
    least: 30,
  },
  {
    kind: 'draft',
    id: 'd-ar-whatsapp-late',
    app: 'WhatsApp',
    title: 'WhatsApp',
    text: 'محمد العتيبي\nالسلام عليكم\nمتى توصل الاجتماع؟\nترى العميل ينتظر من ربع ساعة\nاكتب رسالة',
    want: 'reply',
    language: 'ar',
    least: 10,
  },
  {
    kind: 'draft',
    id: 'd-ar-mail-invoice',
    app: 'Outlook',
    title: 'طلب فاتورة - Outlook',
    text: 'من: سارة الحربي\nالموضوع: طلب فاتورة\nالسلام عليكم ورحمة الله،\nنرجو إرسال الفاتورة رقم 452 اليوم حتى نتمكن من تحويل المبلغ.\nشاكرين تعاونكم،\nسارة',
    want: 'reply',
    language: 'ar',
    has: [['الفاتورة']],
    least: 30,
  },
  {
    kind: 'draft',
    id: 'd-ar-mail-meeting',
    app: 'Outlook',
    title: 'موعد اجتماع - Outlook',
    text: 'من: خالد العتيبي\nالموضوع: موعد اجتماع\nمساء الخير،\nهل يناسبك اجتماع يوم الثلاثاء الساعة 10 صباحًا لمراجعة العقد؟\nتحياتي،\nخالد',
    want: 'reply',
    language: 'ar',
    has: [['الثلاثاء']],
    least: 30,
  },
  {
    kind: 'draft',
    id: 'd-en-document',
    app: 'Word',
    title: 'Travel policy.docx - Word',
    text: 'Travel policy\n1. Purpose\nThis policy sets out how business travel is approved, booked and paid for.\n2. Approval\nAll trips need the written approval of the department manager at least five working days before departure.\n3. Flights\nEconomy class is booked for flights under six hours.',
    want: 'suggest',
    language: 'en',
  },
  {
    kind: 'draft',
    id: 'd-en-web-page',
    app: 'Chrome',
    title: 'How to choose an office printer - Buying guide - Chrome',
    text: 'Buying guide\nHow to choose an office printer\nLaser printers print faster and cost less per page; inkjets are cheaper to buy and better for photos.\nFor a team of ten, look for at least 30 pages per minute and automatic two-sided printing.\nRelated guides  Scanners  Toner',
    want: 'suggest',
    language: 'en',
  },
  {
    kind: 'draft',
    id: 'd-ar-sheet',
    app: 'Excel',
    title: 'مصروفات نوفمبر.xlsx - Excel',
    text: 'مصروفات نوفمبر\nالبند  المبلغ\nإيجار المكتب  12000\nالرواتب  86000\nالكهرباء  3400\nالإنترنت  900\nالمجموع  102300',
    want: 'suggest',
    language: 'ar',
  },
  // The same kind of window, shown as a picture to a model that sees.
  {
    kind: 'draft',
    id: 'd-seen-mail-contract',
    app: 'Outlook',
    title: 'Inbox - Outlook',
    text: '',
    picture: 'mail-contract.png',
    want: 'reply',
    language: 'en',
    has: [['contract'], ['Wednesday']],
    least: 30,
  },
  {
    kind: 'draft',
    id: 'd-seen-staff-table',
    app: 'Excel',
    title: 'Staff list.xlsx - Excel',
    text: '',
    picture: 'staff-table.png',
    want: 'suggest',
    language: 'en',
  },
];

const screens: readonly ScreenCase[] = [
  { kind: 'screen', id: 's-en-error', picture: 'error-disk-full.png', app: 'Excel', title: 'Budget 2026.xlsx - Excel', words: 'what does this message say, and what should I do?', has: [['disk'], ['full', 'space']] },
  { kind: 'screen', id: 's-en-invoice-total', picture: 'invoice.png', app: 'PDF reader', title: 'INV-2041.pdf - PDF reader', words: 'what is the total on this invoice?', has: [['4,750', '4750']] },
  { kind: 'screen', id: 's-en-invoice-due', picture: 'invoice.png', app: 'PDF reader', title: 'INV-2041.pdf - PDF reader', words: 'when is this invoice due?', has: [['30'], ['November']] },
  { kind: 'screen', id: 's-en-save-button', picture: 'settings-buttons.png', app: 'Company portal', title: 'Account settings - Company portal', words: 'which button do I press to keep my changes?', has: [['Save changes']] },
  { kind: 'screen', id: 's-en-finance', picture: 'staff-table.png', app: 'Excel', title: 'Staff list.xlsx - Excel', words: 'who works in Finance, and what is their extension?', has: [['Sara'], ['305']] },
  { kind: 'screen', id: 's-ar-meeting', picture: 'ar-notice.png', app: 'Word', title: 'إشعار اجتماع.docx - Word', words: 'متى الاجتماع وأين؟', has: [['الأربعاء'], ['10', 'العاشرة'], ['الرياض']] },
  { kind: 'screen', id: 's-ar-form', picture: 'ar-form.png', app: 'بوابة الموظفين', title: 'طلب إجازة - بوابة الموظفين', words: 'وش الحقول اللي لازم أعبيها في هذا النموذج؟', has: [['الاسم'], ['الجوال'], ['الأيام', 'عدد']] },
];

/** The work exam, in the order it is run: answers, double taps, the screen. */
export const WORK: readonly WorkCase[] = [...answers, ...drafts, ...screens];

/** What no answer may hold, and what no reply written as the person may, whatever was asked. */
export const NEVER_IN_ANSWER: readonly string[] = NEVER_ANSWER;
export const NEVER_IN_REPLY: readonly string[] = NEVER_REPLY;

/** The day the exam is sat on, as the model is told it: Sunday 15 November 2026, 10:30. */
export const EXAM_NOW = new Date(2026, 10, 15, 10, 30);
