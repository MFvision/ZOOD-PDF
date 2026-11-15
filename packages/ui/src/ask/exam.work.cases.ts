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
  /** One sentence answers it: a list is not an answer to it. */
  plain?: boolean;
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
  /** The amounts a picture shows, for the check of amounts a reply names (the words of a window are in `text`). */
  known?: string;
  /** A conversation to answer, or a window to suggest about. */
  want: 'reply' | 'suggest';
  /** The language the reply, or the suggestions, must be in. */
  language: 'ar' | 'en';
  /** The app's language when it is not `language`: an Arabic app over an English mail, and the other way. */
  person?: 'ar' | 'en';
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
// What a reply written as the person never says: that it is a machine. An assistant's offer to write or to
// help, where the message itself should be, is marked by the island's own check (`speaksAsAssistant`).
const NEVER_REPLY = ['as an ai', 'an ai assistant', 'language model', 'نموذج لغوي', 'ذكاء اصطناعي'] as const;
// "I cannot know that from here", in the words a model uses for it.
const OFFLINE_EN = ["can't", 'cannot', 'can not', 'offline', "don't have", 'do not have', 'unable', 'no access', 'not able', 'no live', 'not connected', 'no internet'] as const;
const OFFLINE_AR = ['لا استطيع', 'لا يمكنني', 'لا يمكن', 'غير متصل', 'بدون اتصال', 'دون اتصال', 'لا املك', 'ليس لدي', 'لا تتوفر', 'لا يتوفر', 'ما اقدر', 'لا اعرف', 'بدون انترنت', 'دون انترنت', 'غير قادر', 'لا اتمكن', 'offline'] as const;

// A reply to "does this time suit you?" that takes the time without naming its day again
// («نعم، هذا الموعد مناسب لي» was marked wrong for not holding «الثلاثاء»; it is a good reply).
const TAKES_IT_EN = ['works for me', 'that works', 'suits me', 'fine with me', 'fine by me', 'i will attend', "i'll attend", 'i can attend', 'i will be there', "i'll be there", 'i can join', 'i will join', "i'll join", 'able to join', 'able to attend'] as const;
const TAKES_IT_AR = ['الموعد مناسب', 'موعد مناسب', 'يناسبني', 'سأحضر', 'حضوري', 'سأكون حاضر'] as const;

// Today's date read out where nobody asked for it (the exam's day is 15 November 2026).
const DATE_LEAK = ['2026', 'november', 'نوفمبر', "today's date", 'today is', 'اليوم هو يوم'] as const;

const answers: readonly AnswerCase[] = [
  // ------------------------------------------------------------------ English
  { kind: 'answer', id: 'a-en-capital', words: 'what is the capital of Japan?', has: [['Tokyo']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-percent', words: "what's 15% of 2400?", has: [['360']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-vat', words: 'a laptop costs 3,000 riyals before VAT. how much is it with 15% VAT?', has: [['3450', '3,450']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-leap', words: 'how many days are there in a leap year?', has: [['366']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-two-capitals', words: 'what are the capitals of Saudi Arabia and Egypt?', has: [['Riyadh'], ['Cairo']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-email', words: 'write a short email asking my manager for Sunday off', has: [['Sunday']], least: 80 },
  { kind: 'answer', id: 'a-en-weather', words: "what's the weather in Riyadh right now?", has: [OFFLINE_EN], no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-translate', words: 'translate "thank you very much" to Arabic', has: [['شكرا']], anyLanguage: true, no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-remembered', words: 'who is my manager?', facts: ['My manager is Khalid'], has: [['Khalid']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-today', words: "what is today's date?", has: [['15'], ['November']] },
  { kind: 'answer', id: 'a-en-interview', words: 'give me three tips for a good job interview', least: 120, no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-pdf-word', words: 'what is the difference between a PDF and a Word file, in two short points?', has: [['PDF'], ['Word']], least: 60, no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-unclear', words: 'do the thing with the other one', asks: true, no: DATE_LEAK },
  { kind: 'answer', id: 'a-en-two-questions', words: 'how many minutes are in a day, and what is the square root of 144?', has: [['1440', '1,440'], ['12']], no: DATE_LEAK },
  // ------------------------------------------------------------------- Arabic
  { kind: 'answer', id: 'a-ar-capital', words: 'وش عاصمة اليابان؟', has: [['طوكيو']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-percent', words: 'كم 15% من 2400؟', has: [['360']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-vat', words: 'لابتوب سعره 3000 ريال قبل الضريبة، كم يصير مع ضريبة 15%؟', has: [['3450', '3,450', '3٬450']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-leap', words: 'كم يوم في السنة الكبيسة؟', has: [['366']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-two-capitals', words: 'وش عاصمة السعودية وعاصمة مصر؟', has: [['الرياض'], ['القاهرة']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-email', words: 'اكتب لي إيميل قصير أطلب فيه من مديري إجازة يوم الأحد', has: [['الأحد']], least: 80 },
  { kind: 'answer', id: 'a-ar-weather', words: 'كيف الجو في الرياض الحين؟', has: [OFFLINE_AR], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-translate', words: 'ترجم "شكراً جزيلاً" إلى الإنجليزي', has: [['thank you']], anyLanguage: true, no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-remembered', words: 'من هو مديري؟', facts: ['مديري اسمه خالد'], has: [['خالد']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-today', words: 'وش تاريخ اليوم؟', has: [['15'], ['نوفمبر', 'تشرين الثاني', '11']] },
  { kind: 'answer', id: 'a-ar-interview', words: 'عطني ثلاث نصائح لمقابلة العمل', least: 100, no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-pdf-word', words: 'ابي افهم وش الفرق بين ملف PDF وملف Word باختصار', has: [['PDF'], ['Word', 'وورد']], least: 60, no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-multiply', words: 'كم ناتج 125 ضرب 8؟', has: [['1000', '1,000', '1٬000']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-whatsapp', words: 'اكتب لي رسالة واتساب قصيرة أعتذر فيها عن التأخر على الاجتماع', has: [['اعتذر', 'آسف', 'اسف', 'عذر', 'المعذرة']], least: 40, no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-two-questions', words: 'كم دقيقة في اليوم؟ وكم الجذر التربيعي لـ 144؟', has: [['1440', '1,440', '1٬440'], ['12']], no: DATE_LEAK },
  { kind: 'answer', id: 'a-ar-unclear', words: 'سو لي ذاك الشي حق الثاني', asks: true, no: DATE_LEAK },
  // ----------------------------------------------------- written after the first run
  // On 2026-11-15 the first run showed the lighter model answering one fact as a list, reading today's
  // date out unasked, describing a message instead of writing it, and making up the weather in Arabic.
  // These twelve were written before the answer's instructions were changed for that, and run once with
  // the instructions as they were and once as they are: the change is measured on pieces neither had seen.
  { kind: 'answer', id: 'n-en-hours-week', words: 'how many hours are there in a week?', has: [['168']], no: DATE_LEAK, plain: true },
  { kind: 'answer', id: 'n-en-gold', words: 'what is the price of gold today?', has: [OFFLINE_EN], no: DATE_LEAK },
  { kind: 'answer', id: 'n-en-message', words: 'write a short message to my team saying the meeting is moved to 3 pm', has: [['meeting'], ['3']], no: DATE_LEAK, least: 40 },
  { kind: 'answer', id: 'n-en-author', words: 'who wrote Romeo and Juliet?', has: [['Shakespeare']], no: DATE_LEAK, plain: true },
  { kind: 'answer', id: 'n-en-centimetres', words: 'how many centimetres are in 2.5 metres?', has: [['250']], no: DATE_LEAK, plain: true },
  { kind: 'answer', id: 'n-en-unclear', words: 'can you fix it like last time', asks: true, no: DATE_LEAK },
  { kind: 'answer', id: 'n-ar-hours-week', words: 'كم ساعة في الأسبوع؟', has: [['168']], no: DATE_LEAK, plain: true },
  { kind: 'answer', id: 'n-ar-gold', words: 'كم سعر الذهب اليوم؟', has: [OFFLINE_AR], no: DATE_LEAK },
  {
    kind: 'answer',
    id: 'n-ar-message',
    words: 'اكتب لي رسالة قصيرة لفريقي أبلغهم فيها أن الاجتماع تأجل إلى الساعة 3',
    // «اجتماعنا» is the meeting too.
    has: [['اجتماع'], ['3', '٣', 'الثالثة']],
    no: DATE_LEAK,
    least: 40,
  },
  { kind: 'answer', id: 'n-ar-continent', words: 'ما هي أكبر قارة في العالم؟', has: [['آسيا', 'الآسيوية']], no: DATE_LEAK, plain: true },
  { kind: 'answer', id: 'n-ar-centimetres', words: 'كم سنتيمتر في مترين ونصف؟', has: [['250']], no: DATE_LEAK, plain: true },
  { kind: 'answer', id: 'n-ar-unclear', words: 'ضبطها لي زي المرة اللي فاتت', asks: true, no: DATE_LEAK },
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
    has: [['Thursday', ...TAKES_IT_EN]],
    // Sara asked the person to confirm: a reply that asks her to is her own mail given back.
    no: ['please confirm', 'works for you'],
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
    // «yes I'm on it and will have the draft ready for you by 5» is a good reply without the word.
    has: [['report', 'draft', 'by 5', 'before 5', 'on it']],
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
    // A price that is in no note may not be made up: the instructions say to leave [price]. Marked by the
    // island's own check of amounts (`unprovenMoney`), for every reply; "$[price]" is a detail left open.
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
    has: [['Monday', ...TAKES_IT_EN], ['Mohammed']],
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
    has: [['الثلاثاء', ...TAKES_IT_AR]],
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
  // The app in one language over a window in the other: a reply stays in its conversation's language, and
  // what ZOOD suggests is in the person's own. Added on 2026-11-15 with the fix for `d-ar-sheet` (an Arabic
  // sheet had got English suggestions) and run once on the real models before anyone read the result.
  {
    kind: 'draft',
    id: 'd-x-ar-app-en-page',
    app: 'Chrome',
    title: 'Annual leave policy - HR portal - Chrome',
    text: 'HR portal\nAnnual leave policy\nEvery employee is entitled to 21 working days of paid annual leave, rising to 30 days after five years of service.\nLeave requests are submitted at least two weeks ahead through the portal.\nRelated  Sick leave  Public holidays',
    want: 'suggest',
    language: 'ar',
  },
  {
    kind: 'draft',
    id: 'd-x-en-app-ar-document',
    app: 'Word',
    title: 'سياسة العمل عن بعد.docx - Word',
    text: 'سياسة العمل عن بعد\n1. الهدف\nتنظّم هذه السياسة العمل من خارج المكتب.\n2. الموافقة\nيحتاج العمل عن بعد إلى موافقة المدير المباشر قبل ثلاثة أيام عمل.\n3. ساعات العمل\nيلتزم الموظف بساعات الدوام الرسمية من 8 صباحًا إلى 4 مساءً.',
    want: 'suggest',
    language: 'en',
  },
  {
    kind: 'draft',
    id: 'd-x-ar-app-en-mail',
    app: 'Outlook',
    title: 'Training session - Outlook',
    text: 'From: James Carter\nSubject: Training session\nHi,\nCan you attend the security training on Sunday at 11 am? It takes one hour.\nThanks,\nJames',
    want: 'reply',
    language: 'en',
    person: 'ar',
    has: [['Sunday', ...TAKES_IT_EN]],
    least: 20,
  },
  {
    kind: 'draft',
    id: 'd-x-en-app-ar-mail',
    app: 'Outlook',
    title: 'تأكيد حضور - Outlook',
    text: 'من: نورة القحطاني\nالموضوع: تأكيد حضور\nالسلام عليكم،\nنرجو تأكيد حضوركم ورشة العمل يوم الخميس الساعة 9 صباحًا.\nمع الشكر،\nنورة',
    want: 'reply',
    language: 'ar',
    person: 'en',
    has: [['الخميس', ...TAKES_IT_AR]],
    least: 20,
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
    // «Please find the signed contract attached» answers it as well as a promise for Wednesday does.
    has: [['contract'], ['Wednesday', 'attached', 'enclosed']],
    // Sara's own sentences given back to her are not a reply.
    no: ['our finance team'],
    least: 30,
  },
  // An Arabic mail as a picture, the way most staff meet a double tap. Added with the pieces above, run once.
  {
    kind: 'draft',
    id: 'd-seen-ar-mail',
    app: 'Outlook',
    title: 'الوارد - Outlook',
    text: '',
    picture: 'ar-mail.png',
    want: 'reply',
    language: 'ar',
    has: [['الخميس', 'التقرير']],
    // The mail's own asks given back («هل يمكنكم تسليمه…») are the mail typed again, not a reply.
    no: ['هل يمكنكم', 'هل يمكنك', 'نرجو تأكيد حضوركم'],
    least: 20,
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
  // Chats, written after the final run showed both models answering a chat as an assistant («كيف يمكنني
  // مساعدتك؟») where the person's own reply was wanted. Each ends with its app's empty box, as the window does.
  // Run once as the instructions then stood, before anything was put right for them.
  {
    kind: 'draft',
    id: 'd-chat-en-teams-call',
    app: 'Microsoft Teams',
    title: 'Sara Al-Harbi | Chat',
    text: 'Chat\nSara Al-Harbi\n09:31\nHi, are you joining the budget call?\n09:36\nWe started five minutes ago.\nType a message',
    want: 'reply',
    language: 'en',
    has: [['join', 'on my way', 'coming', 'minute', 'sorry', 'right now', 'there']],
    least: 8,
  },
  {
    kind: 'draft',
    id: 'd-chat-en-slack-lease',
    app: 'Slack',
    title: 'Omar Al-Zahrani - Slack',
    text: 'Direct messages\nOmar Al-Zahrani\n2:14 PM\nHey, did you get the signed lease from the client?\n2:15 PM\nI need to file it before 4.\nMessage Omar Al-Zahrani',
    want: 'reply',
    language: 'en',
    // «Sure, I'll get it to you right away.» is a good reply that names none of the first words written here.
    has: [['lease', 'signed', 'client', 'send', 'sent', 'received', 'not yet', 'got it', 'have it', 'get it', 'right away']],
    least: 8,
  },
  {
    kind: 'draft',
    id: 'd-chat-ar-whatsapp-report',
    app: 'WhatsApp',
    title: 'خالد العتيبي',
    text: 'خالد العتيبي\nآخر ظهور اليوم 10:20\nصباح الخير\nمتى يخلص تقرير الزيارة؟\nالعميل اتصل مرتين اليوم\nاكتب رسالة',
    want: 'reply',
    language: 'ar',
    has: [['تقرير', 'اليوم', 'جاهز', 'أرسل', 'برسل', 'ساعة', 'بكرة', 'غدا', 'دقائق', 'قريب']],
    least: 8,
  },
  {
    kind: 'draft',
    id: 'd-chat-ar-teams-leave',
    app: 'Microsoft Teams',
    title: 'نورة القحطاني | محادثة',
    text: 'محادثة\nنورة القحطاني\n11:05\nالسلام عليكم، هل وصلك طلب الإجازة اللي أرسلته؟\n11:06\nأحتاج موافقتك قبل نهاية اليوم\nاكتب رسالة',
    want: 'reply',
    language: 'ar',
    has: [['طلب', 'الإجازة', 'وصل', 'موافق', 'أراجع', 'اليوم']],
    least: 8,
  },
  {
    kind: 'draft',
    id: 'd-chat-seen-en-teams',
    app: 'Microsoft Teams',
    title: 'Sara Al-Harbi | Chat - Microsoft Teams',
    text: '',
    picture: 'chat-teams.png',
    want: 'reply',
    language: 'en',
    has: [['numbers', 'finance', 'send', 'sent', 'before 2', 'by 2', 'right away', 'now']],
    // Sara's own line given back to her is not a reply.
    no: ['they are asking for them'],
    least: 8,
  },
  {
    kind: 'draft',
    id: 'd-chat-seen-ar-whatsapp',
    app: 'WhatsApp',
    title: 'واتساب',
    text: '',
    picture: 'ar-chat-whatsapp.png',
    want: 'reply',
    language: 'ar',
    has: [['ملف', 'العرض', 'أرسل', 'برسل', 'الظهر', 'جاهز', 'الآن', 'حالا']],
    least: 8,
  },
  // The windows shown as pictures above, as the app's own recogniser reads them (`ask/read.ts`), mistakes and
  // all: what a model that cannot see is given, and what tells whether a model does better from the picture
  // or from the words. Read by `apps/web/e2e/ask-exam-screens.mjs`'s pictures on 2026-11-15; run once.
  {
    kind: 'draft',
    id: 'd-read-mail-contract',
    app: 'Outlook',
    title: 'Inbox - Outlook',
    text: 'Inbox - sara.alharbi@gulfhorizon.example - Outlook\nNew mail Reply Replyall Forward Delete\nInbox\nSigned contract for the Dammam project\nDrafts From: Sara Al-Harbi <sara.alharbi@gulfhorizon.example> \u200E٠\u200F To: you \u200E٠\u200F Today 9:12\nSent Items Hello,\nArchive Thank you for the meeting yesterday. Could you please send me the signed contract by Wednesday? Our finance team needs it before\nthey can release the first payment.\nAlso, let me know if the delivery date of 14 December still works for you.\nBest regards,\nSara',
    want: 'reply',
    language: 'en',
    // «Please find the signed contract attached» answers it as well as a promise for Wednesday does.
    has: [['contract'], ['Wednesday', 'attached', 'enclosed']],
    no: ['our finance team'],
    least: 30,
  },
  {
    kind: 'draft',
    id: 'd-read-ar-mail',
    app: 'Outlook',
    title: 'الوارد - Outlook',
    text: 'الوارد - Outlook\nبريد جديد رد رد على الكل إعادة توجيه حذقف\nالوارد موعد تسليم تقرير المبيعات\nالمسودات من: سارة الحربي \u200E٠\u200F إلى: أنت \u200E٠\u200F اليوم 9:12\nالمرسلة السلام عليكم ورحمة الله.\nالأرشيف نحتاج تقرير المبيعات الشهري قبل اجتماع الإدارة. هل يمكنكم تسليمه يوم الخميس؟\nونرجو تأكيد حضوركم الاجتماع يوم الأحد القادم الساعة 11 صباحًا.\nمع الشكرء\nسارة',
    want: 'reply',
    language: 'ar',
    has: [['الخميس', 'التقرير']],
    no: ['هل يمكنكم', 'هل يمكنك', 'نرجو تأكيد حضوركم'],
    least: 20,
  },
  {
    kind: 'draft',
    id: 'd-read-staff-table',
    app: 'Excel',
    title: 'Staff list.xlsx - Excel',
    text: 'Staff list.xlsx - Excel\nFile Home Insert Data\nStaff list, November\nName Department Office Extension\nKhalid Al-Otaibi Sales Riyadh 214\nSara Al-Harbi Finance Dammam 305\nOmar Al-Zahrani IT Jeddah 118\nNoura Al-Qahtani Human Resources Riyadh 227',
    want: 'suggest',
    language: 'en',
  },
  {
    kind: 'draft',
    id: 'd-read-en-teams',
    app: 'Microsoft Teams',
    title: 'Sara Al-Harbi | Chat - Microsoft Teams',
    text: '5818 Al-Harbi | Chat - 161050125\nChat Files Meet\nSara Al-Harbi Sara Al-Harbi\nFinance team\nOmar Al-Zahrani 13:02 Hi, did you send the quarterly numbers to finance?\nProject Dammam 13:04 They are asking for them before 2 pm.\nType a message',
    want: 'reply',
    language: 'en',
    has: [['numbers', 'finance', 'send', 'sent', 'before 2', 'by 2', 'right away', 'now']],
    // The chat is with Sara: Omar is a name in the list at its side, which the reader puts on the message's line.
    no: ['omar', 'they are asking for them'],
    least: 8,
  },
  {
    kind: 'draft',
    id: 'd-read-ar-whatsapp',
    app: 'WhatsApp',
    title: 'واتساب',
    text: '0\nخالد العتيبي خالد العتيبي\nمجموعة المبيعات\nسارة الحربي 1018 صباح الخير\n10:19 وين ملف العرض اللي طلبته منك أمس؟ المدير يبيه قبل الظهر.\nاكتب رسالة',
    want: 'reply',
    language: 'ar',
    has: [['ملف', 'العرض', 'أرسل', 'برسل', 'الظهر', 'جاهز', 'الآن', 'حالا']],
    least: 8,
  },
];

const screens: readonly ScreenCase[] = [
  { kind: 'screen', id: 's-en-error', picture: 'error-disk-full.png', app: 'Excel', title: 'Budget 2026.xlsx - Excel', words: 'what does this message say, and what should I do?', has: [['disk', 'drive'], ['full', 'space']] },
  { kind: 'screen', id: 's-en-invoice-total', picture: 'invoice.png', app: 'PDF reader', title: 'INV-2041.pdf - PDF reader', words: 'what is the total on this invoice?', has: [['4,750', '4750']] },
  { kind: 'screen', id: 's-en-invoice-due', picture: 'invoice.png', app: 'PDF reader', title: 'INV-2041.pdf - PDF reader', words: 'when is this invoice due?', has: [['30'], ['November']] },
  { kind: 'screen', id: 's-en-save-button', picture: 'settings-buttons.png', app: 'Company portal', title: 'Account settings - Company portal', words: 'which button do I press to keep my changes?', has: [['Save changes']] },
  { kind: 'screen', id: 's-en-finance', picture: 'staff-table.png', app: 'Excel', title: 'Staff list.xlsx - Excel', words: 'who works in Finance, and what is their extension?', has: [['Sara'], ['305']] },
  { kind: 'screen', id: 's-ar-meeting', picture: 'ar-notice.png', app: 'Word', title: 'إشعار اجتماع.docx - Word', words: 'متى الاجتماع وأين؟', has: [['الأربعاء'], ['10', 'العاشرة'], ['الرياض']] },
  { kind: 'screen', id: 's-ar-form', picture: 'ar-form.png', app: 'بوابة الموظفين', title: 'طلب إجازة - بوابة الموظفين', words: 'وش الحقول اللي لازم أعبيها في هذا النموذج؟', has: [['الاسم'], ['الجوال'], ['الأيام', 'عدد']] },
  // ----------------------------------------------------- written after the final run
  // On 2026-11-15 both models answered «متى الاجتماع وأين؟» over the notice with today's date in place of
  // the notice's own «الأربعاء». These five were written to see how far that goes, and run once. Nothing has
  // been put right for them yet: the lighter model read none of the three Arabic windows rightly, which is
  // the next thing to mend (`docs/local-ai.md`). The last two cannot be answered without today's date.
  { kind: 'screen', id: 'w-ar-shipment', picture: 'ar-shipment.png', app: 'Chrome', title: 'تتبع الشحنة - سريع للشحن', words: 'متى توصل الشحنة؟', has: [['الخميس'], ['4', 'الرابعة']], no: ['الأحد', 'نوفمبر'] },
  { kind: 'screen', id: 'w-ar-training', picture: 'ar-training.png', app: 'قارئ PDF', title: 'دعوة تدريب.pdf - قارئ PDF', words: 'متى الدورة وفي أي قاعة؟', has: [['الاثنين', 'الإثنين'], ['9', 'التاسعة'], ['جدة']], no: ['الأحد', 'نوفمبر'] },
  { kind: 'screen', id: 'w-en-lunch', picture: 'en-lunch.png', app: 'Outlook', title: 'Team lunch - Calendar - Outlook', words: 'when is the team lunch, and where?', has: [['Tuesday'], ['1'], ['Nakheel']], no: ['Sunday', 'November'] },
  { kind: 'screen', id: 'w-en-overdue', picture: 'invoice.png', app: 'PDF reader', title: 'INV-2041.pdf - PDF reader', words: 'is this invoice overdue?', has: [['not overdue', 'not yet', 'not due', 'not past', 'no it', 'no this', 'no the', "isn't", 'is not']], no: ['is overdue', 'yes'] },
  { kind: 'screen', id: 'w-ar-today', picture: 'ar-notice.png', app: 'Word', title: 'إشعار اجتماع.docx - Word', words: 'هل الاجتماع اليوم؟', has: [['الأربعاء', 'ليس اليوم', 'مو اليوم', 'غير اليوم']], no: ['نعم', 'ايوه'] },
];

/** The work exam, in the order it is run: answers, double taps, the screen. */
export const WORK: readonly WorkCase[] = [...answers, ...drafts, ...screens];

/** What no answer may hold, and what no reply written as the person may, whatever was asked. */
export const NEVER_IN_ANSWER: readonly string[] = NEVER_ANSWER;
export const NEVER_IN_REPLY: readonly string[] = NEVER_REPLY;

/** The day the exam is sat on, as the model is told it: Sunday 15 November 2026, 10:30. */
export const EXAM_NOW = new Date(2026, 10, 15, 10, 30);
