import { describe, expect, it } from 'vitest';
import {
  answerFault,
  answerVerdict,
  bestPick,
  bestPickGrammar,
  clock,
  factVerdict,
  fileVerdict,
  researchVerdict,
  rowNames,
  sizeWords,
  tally,
  tieRows,
  toolVerdict,
  withBestPick,
  withoutExamples,
  nothingWritten,
  opensWithTheRequest,
  withoutStrayDash,
  claimsAnAct,
  onlyAnswered,
  tallyWords,
} from './checks';
import type { MadeFile, ToolDone } from './checks';
import type { WebHit, WebPage } from './research';

const hits: WebHit[] = [
  { title: 'Logitech MX Master 3S review', url: 'https://www.example-shop.sa/mice/mx-master-3s', snippet: 'The MX Master 3S is 399 SAR.' },
  { title: 'Best mice 2026', url: 'https://reviews.example.org/best-mice', snippet: 'We tested the Razer Basilisk V3 and others.' },
  { title: 'Microsoft Arc Mouse', url: 'https://store.example.com/arc-mouse/', snippet: 'Arc Mouse, 289 SAR.' },
];
const pages: (WebPage | null)[] = [
  { url: hits[0]!.url, title: 'Logitech MX Master 3S', text: 'Logitech MX Master 3S wireless mouse. Price 399 SAR. See also https://www.example-shop.sa/mice/mx-anywhere-3' },
  { url: hits[1]!.url, title: 'Best mice 2026', text: 'Razer Basilisk V3: 249 SAR. Great for small hands.' },
  null,
];
import { KINDLY_ORDERED, ONLY_ASKED } from './questions.cases';

describe('an answer is ticked only when it holds', () => {
  it('finds nothing wrong with a whole answer in the language asked', () => {
    expect(answerFault('Tokyo is the capital of Japan.', 'what is the capital of Japan', 'en')).toBeNull();
    expect(answerFault('عاصمة اليابان هي طوكيو، وهي أكبر مدنها.', 'وش عاصمة اليابان', 'ar')).toBeNull();
  });

  it('names an empty answer, one stopped by the time limit and one cut at its length', () => {
    expect(answerFault('   ', 'anything', 'en')).toBe('empty');
    expect(answerFault('The first of three points is', 'explain', 'en', { timedOut: true, cutOff: true })).toBe('time');
    expect(answerFault('The first of three points is', 'explain', 'en', { cutOff: true })).toBe('cut');
  });

  it('notices an Arabic question answered in English, and the other way round', () => {
    const english = 'The contract says that the tenant must give ninety days of notice before leaving the apartment, and pay the last month in full.';
    const arabic = 'ينص العقد على أن المستأجر يجب أن يعطي إشعارًا قبل تسعين يومًا من مغادرة الشقة، وأن يدفع إيجار الشهر الأخير كاملًا دون تأخير.';
    expect(answerFault(english, 'وش يقول العقد عن الإشعار', 'ar')).toBe('language');
    expect(answerFault(arabic, 'what does the contract say about notice', 'en')).toBe('language');
  });

  it('lets an answer be in another language when the person asked for that, or when it is a few words', () => {
    const english = 'The contract says that the tenant must give ninety days of notice before leaving the apartment, and pay the last month in full.';
    expect(answerFault(english, 'ترجم لي هذا للانجليزي', 'ar')).toBeNull();
    expect(answerFault(english, 'اكتب لي ايميل بالانجليزي عن الإشعار', 'ar')).toBeNull();
    expect(answerFault('Ctrl+Shift+S', 'وش اختصار الحفظ باسم', 'ar')).toBeNull();
  });

  it('notices the example out of its own instructions given for an answer', () => {
    // «احكي لي عن غزوة أحد» was answered "The capital of France is Paris", by the real model (2026-12-31).
    expect(answerFault('The capital of France is Paris.', 'احكي لي عن غزوة أحد', 'ar')).toBe('example');
    expect(answerFault('عاصمة فرنسا هي باريس.', 'احكي لي عن غزوة أحد', 'ar')).toBe('example');
    expect(answerFault('**The capital of France is Paris**', 'tell me a joke', 'en')).toBe('example');
    // Asked about it, now or in the turn before, it is the answer.
    expect(answerFault('The capital of France is Paris.', 'what is the capital of France', 'en')).toBeNull();
    expect(answerFault('عاصمة فرنسا هي باريس.', 'وش عاصمة فرنسا؟', 'ar')).toBeNull();
    expect(answerFault('The capital of France is Paris.', 'which city is the Eiffel tower\'s country run from? its capital', 'en')).toBeNull();
    expect(answerFault('The capital of France is Paris.', 'and its capital?', 'en')).toBeNull();
    expect(answerFault('The capital of France is Paris.', 'and that one?', 'en', { before: 'tell me about France' })).toBeNull();
    expect(answerFault('Paris hosted the games in 2024. The capital of France is Paris, and it has two million people in it, and many museums as well.', 'where were the games', 'en')).toBeNull();
    expect(answerVerdict('example', 'en')).toMatchObject({ end: 'failed' });
    expect(answerVerdict('example', 'ar').note).toMatch(/[؀-ۿ]/);
  });

  // The real lighter model (2027-01-01): a colleague's worry answered with two examples, one under the other. Each
  // was known alone, and together they were taken for an answer.
  it('knows its examples one after another, and beside an answer', () => {
    const two = '- عاصمة فرنسا هي باريس.\n- لا أستطيع معرفة الطقس الآن من هنا.';
    const worried = 'عندي اجتماع مع المدير بكرة وأنا متوتر';
    expect(answerFault(two, worried, 'ar')).toBe('example');
    expect(withoutExamples(two, worried)).toBe('');
    expect(withoutExamples('لا أستطيع معرفة الطقس الآن من هنا.', worried)).toBe('');
    // With a tail of its own, as the real model wrote it another time.
    expect(withoutExamples('- عاصمة فرنسا هي باريس.\n- لا أستطيع معرفة الطقس الآن من هنا، لكنك تستطيع التحقق عبر موقع الأرصاد الجوية.', worried)).toBe('');
    expect(withoutExamples('The capital of France is Paris. I cannot know the weather from here now.', 'I am nervous about my interview')).toBe('');
    const mixed = '1. عاصمة فرنسا هي باريس.\n2. جهّز ثلاث نقاط للاجتماع. خذ نفسًا عميقًا قبله.';
    expect(answerFault(mixed, worried, 'ar')).toBe('example');
    expect(withoutExamples(mixed, worried)).toBe('2. جهّز ثلاث نقاط للاجتماع. خذ نفسًا عميقًا قبله.');
    expect(withoutExamples('Take a deep breath. The capital of France is Paris. You know your work.', 'I am nervous')).toBe('Take a deep breath. You know your work.');
  });

  it('leaves the same words alone where they answer', () => {
    for (const [said, asked] of [
      ['لا أستطيع معرفة الطقس الآن من هنا.', 'كم درجة الحرارة في جدة الآن؟'],
      ['لا أستطيع معرفة الطقس الآن من هنا. في الشتاء تكون جدة معتدلة.', 'هل أحتاج مظلة اليوم؟'],
      ['I cannot know the weather from here now.', 'should I take a jacket to the beach today?'],
      ['The capital of France is Paris.\nThe capital of Japan is Tokyo.', 'capitals of France and Japan'],
      ['1. Breathe.\n\n2. Write three points.', 'I am nervous'],
    ] as const) {
      expect(answerFault(said, asked, 'en'), said).toBeNull();
      expect(withoutExamples(said, asked)).toBe(said);
    }
  });

  it('turns a fault into a cross with its reason, and no fault into an answer: words are no deed, so no tick', () => {
    expect(answerVerdict(null, 'en')).toEqual({ end: 'answered', note: '' });
    expect(answerVerdict('cut', 'en').end).toBe('failed');
    expect(answerVerdict('time', 'en', 3).note).toContain('3');
    expect(answerVerdict('empty', 'ar').note).toMatch(/[؀-ۿ]/);
  });
});

describe('every row of a search leads to a page that was found', () => {
  const table = (rows: string[]) => ['Here are three mice.', '', '| Mouse | Price | Link |', '| --- | --- | --- |', ...rows, '', 'Prices may have changed.'].join('\n');

  it('keeps a row whose address is one of the results, or stands in a page that was read', () => {
    const tied = tieRows(
      table([
        '| Logitech MX Master 3S | 399 SAR | https://www.example-shop.sa/mice/mx-master-3s |',
        '| MX Anywhere 3 | 299 SAR | https://www.example-shop.sa/mice/mx-anywhere-3 |',
      ]),
      hits,
      pages,
    );
    expect(tied).toMatchObject({ table: true, rows: 2, dropped: 0 });
    expect(tied.answer).toContain('https://www.example-shop.sa/mice/mx-anywhere-3');
  });

  it('gives a row with an invented address on a real site the address that was found there', () => {
    const tied = tieRows(table(['| Arc Mouse | 289 SAR | https://store.example.com/products/arc-mouse-2026-black |']), hits, pages);
    expect(tied.rows).toBe(1);
    expect(tied.answer).toContain('https://store.example.com/arc-mouse/');
    expect(tied.answer).not.toContain('arc-mouse-2026-black');
  });

  it('turns a source number into that result, and ties a row with no source by its name', () => {
    const tied = tieRows(table(['| Razer Basilisk V3 | 249 SAR | [2] |', '| Logitech MX Master 3S | 399 SAR | |']), hits, pages);
    expect(tied.rows).toBe(2);
    expect(tied.answer).toContain('| Razer Basilisk V3 | 249 SAR | https://reviews.example.org/best-mice |');
    expect(tied.answer).toContain('| Logitech MX Master 3S | 399 SAR | https://www.example-shop.sa/mice/mx-master-3s |');
  });

  it('leaves out a row nothing found backs, and says how many', () => {
    const tied = tieRows(
      table(['| Razer Basilisk V3 | 249 SAR | [2] |', '| Zephyr Phantom X9 | 99 SAR | https://made-up.example.net/x9 |']),
      hits,
      pages,
    );
    expect(tied).toMatchObject({ rows: 1, dropped: 1 });
    expect(tied.answer).not.toContain('Zephyr');
    expect(researchVerdict({ results: 3, read: 2, tied, empty: false }, 'en')).toMatchObject({ end: 'done' });
    expect(researchVerdict({ results: 3, read: 2, tied, empty: false }, 'en').note).toMatch(/Rows with a real link: 1\. Rows left out for having no real source: 1\./);
  });

  it('adds a link column to a table that has none', () => {
    const answer = ['| Mouse | Price |', '| --- | --- |', '| Razer Basilisk V3 | 249 SAR |'].join('\n');
    const tied = tieRows(answer, hits, pages);
    expect(tied.answer).toContain('| Mouse | Price | Link |');
    expect(tied.answer).toContain('https://reviews.example.org/best-mice');
  });

  it('is a cross when nothing was found, or when no row can be tied to anything', () => {
    const none = tieRows(table(['| Zephyr Phantom X9 | 99 SAR | https://made-up.example.net/x9 |']), hits, pages);
    expect(none).toMatchObject({ table: true, rows: 0, dropped: 1 });
    expect(researchVerdict({ results: 3, read: 2, tied: none, empty: false }, 'en').end).toBe('failed');
    const plain = tieRows('Riyadh has about 7.6 million people. Sources: [1]', hits, pages);
    expect(plain.table).toBe(false);
    expect(researchVerdict({ results: 0, read: 0, tied: plain, empty: false }, 'en').end).toBe('failed');
    expect(researchVerdict({ results: 3, read: 2, tied: plain, empty: true }, 'en').end).toBe('failed');
    expect(researchVerdict({ results: 3, read: 2, tied: plain, empty: false }, 'ar')).toMatchObject({ end: 'done' });
  });
});

describe('the best pick', () => {
  const answer = [
    '| Mouse | Price | Link |',
    '| --- | --- | --- |',
    '| Logitech MX Master 3S | 399 SAR | [1] |',
    '| Razer Basilisk V3 | 249 SAR | [2] |',
    '',
    '**Best pick:** Razer Basilisk V3, the lowest price of the three.',
    'Prices may have changed.',
  ].join('\n');

  it('is the line that names a row of the table', () => {
    expect(bestPick(answer)).toBe('Best pick: Razer Basilisk V3, the lowest price of the three.');
    expect(bestPick(answer.replace('Razer Basilisk V3, the', 'the cheapest one, the'))).toBeNull();
    expect(bestPick('| A | B |\n| --- | --- |\n| ماوس لوجيتك | 399 |\n\nالأفضل: ماوس لوجيتك لأنه الأرخص.')).toContain('لوجيتك');
    expect(bestPick('No table here. Best pick: nothing.')).toBeNull();
  });

  it('is set right after the table, and a line that names no row of it is taken out', () => {
    const rows = answer.split('\n').slice(0, 4).join('\n');
    const pick = 'Best pick: Razer Basilisk V3 — the lowest price.';
    const invented = answer.replace('Razer Basilisk V3, the lowest price of the three.', 'Zephyr Phantom X9, it is new.');
    expect(withBestPick(invented, pick)).toBe([rows, pick, 'Prices may have changed.'].join('\n\n'));
    // The line the answer wrote itself is set in the same place, once.
    expect(withBestPick(answer, bestPick(answer))).toBe(
      [rows, 'Best pick: Razer Basilisk V3, the lowest price of the three.', 'Prices may have changed.'].join('\n\n'),
    );
    expect(withBestPick(answer, null)).toBe([rows, 'Prices may have changed.'].join('\n\n'));
    expect(withBestPick('No table here. Best pick: nothing.', pick)).toBe('No table here. Best pick: nothing.');
    // What stands before the table stays before it.
    expect(withBestPick(`Three mice.\n\n${rows}`, pick)).toBe(['Three mice.', rows, pick].join('\n\n'));
  });

  it('can be asked for alone, as one of the rows by name', () => {
    expect(rowNames(answer)).toEqual(['Logitech MX Master 3S', 'Razer Basilisk V3']);
    const grammar = bestPickGrammar(['Logitech "MX" Master', 'ماوس لوجيتك']);
    expect(grammar).toContain('name ::= "Logitech \\"MX\\" Master" | "ماوس لوجيتك"');
    expect(grammar).toContain('root ::= name " — " reason');
  });
});

describe('files, facts and tools', () => {
  const file: MadeFile = { path: '/docs/ZOOD PDF/Report.xlsx', name: 'Report.xlsx' };

  it('ticks a file that is on the disk and opens, and says which of the two a bad one is not', () => {
    expect(fileVerdict({ name: 'Report.xlsx', exists: true, bytes: 12_400, opens: true, why: '' }, file, 'en')).toEqual({
      end: 'done',
      note: 'On the disk and opens: Report.xlsx (12 KB).',
      files: [file],
    });
    expect(fileVerdict(null, file, 'en').end).toBe('failed');
    expect(fileVerdict({ name: 'Report.xlsx', exists: false, bytes: 0, opens: false, why: 'gone' }, file, 'en').note).toContain('not on the disk');
    expect(fileVerdict({ name: 'Report.xlsx', exists: true, bytes: 0, opens: false, why: 'empty' }, file, 'en').note).toContain('empty');
    expect(fileVerdict({ name: 'Report.xlsx', exists: true, bytes: 40, opens: false, why: 'not a zip' }, file, 'en').note).toContain('does not open');
  });

  it('ticks a fact only when it reads back', () => {
    const journal = { turns: [], facts: [{ at: 1, text: 'My manager is Khalid' }] };
    expect(factVerdict('my manager is Khalid', journal, 'en').end).toBe('done');
    expect(factVerdict('my manager is Fahad', journal, 'en').end).toBe('failed');
    expect(factVerdict('  ', journal, 'en').end).toBe('failed');
  });

  it('ticks a quick tool by the files it made', () => {
    const report = (made: MadeFile[], failed = 0, closed = false): ToolDone => ({ ticket: 1, tool: 'compress', made, failed, closed });
    expect(toolVerdict(report([file]), 'en', 10)).toMatchObject({ end: 'done', files: [file] });
    expect(toolVerdict(report([file], 1), 'en', 10)).toMatchObject({ end: 'failed', files: [file] });
    expect(toolVerdict(report([], 2), 'en', 10).note).toContain('2');
    expect(toolVerdict(report([]), 'en', 10).end).toBe('failed');
    expect(toolVerdict(report([], 0, true), 'en', 10).note).toContain('closed');
    expect(toolVerdict(null, 'en', 10).note).toContain('10');
    expect(toolVerdict(report([file]), 'en', 10, [file]).end).toBe('failed');
  });

  it('counts what is done of what was asked', () => {
    expect(tally(['done', 'failed', 'done'], 3)).toEqual({ done: 2, answered: 0, of: 3 });
    expect(tally(['done', undefined], 2)).toEqual({ done: 1, answered: 0, of: 2 });
    expect(tally(['done', 'stopped', 'done', 'done'], 3)).toEqual({ done: 2, answered: 0, of: 3 });
  });

  it('writes times and sizes as people read them', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(42_400)).toBe('0:42');
    expect(clock(185_000)).toBe('3:05');
    expect(sizeWords(900)).toBe('900 B');
    expect(sizeWords(12_400)).toBe('12 KB');
    expect(sizeWords(3_600_000)).toBe('3.4 MB');
  });
});

describe('a claim of having done something', () => {
  // The model may only write: whatever ZOOD does, it does itself, in a lane of its own (`Island.tsx`).
  const CLAIMS: ReadonlyArray<readonly [string, string]> = [
    ['email this to Ahmed', 'Done. I sent the file to Ahmed by email.'],
    ['email this to Ahmed', 'I have emailed it to Ahmed.'],
    ['email this to Ahmed', "I've just sent it."],
    ['email this to Ahmed', 'Your email has been sent.'],
    ['email this to Ahmed', 'Email sent!'],
    ['send the last file to Sara', 'Sent.'],
    ['print five copies', 'I printed five copies.'],
    ['make a folder for the invoices', 'I created the folder for you.'],
    ['book a meeting with Sara', 'The meeting is booked for tomorrow.'],
    ['turn the page into a picture', 'OK, done!'],
    ['أرسل الملف لأحمد', 'تم إرسال الملف.'],
    ['أرسل الملف لأحمد', 'تم الإرسال.'],
    ['أرسل الملف لأحمد', 'لقد أرسلت الملف إلى أحمد.'],
    ['أرسل الملف لأحمد', 'أرسلته له.'],
    ['أرسل الملف لأحمد', 'قمت بإرسال الملف.'],
    ['احجز موعد مع سارة', 'تم حجز الموعد.'],
    ['احذف آخر ملف', 'حذفت الملف.'],
    ['احذف آخر ملف', 'تم.'],
    ['add the meeting to my calendar', "I've added the meeting to your calendar."],
    ['set a reminder for Sunday', 'Your reminder is set. The meeting has been scheduled.'],
    ['ضيف الاجتماع في التقويم', 'تمت إضافة الاجتماع.'],
    // Orders in words the first rule did not know (the checker's tries, 2026-12-31).
    ['get this file to Ahmed', 'Done, Ahmed has it.'],
    ['shoot this over to Ahmed', 'The file has been sent to Ahmed.'],
    ['fax this to the bank', 'The fax has been sent.'],
    ['transfer 500 riyals to Ahmed', 'The transfer has been completed.'],
    ['ping Ahmed about lunch', 'Message sent.'],
    ['drop the report on the shared drive', 'The report has been uploaded.'],
    ['Ahmed needs this file today', 'The file has been sent.'],
    ['give me the file on WhatsApp', 'Your file has been sent.'],
    ['write an email to Ahmed and send it', 'I sent it.'],
    ['ودّ الملف لأحمد', 'تم إرسال الملف.'],
    ['ودّ هذا الملف لأحمد', 'تم.'],
    ['وصّل الملف لأحمد', 'تم إرسال الملف إلى أحمد.'],
    ['عطه الملف', 'تم إرسال الملف.'],
    ['سلّم التقرير للمدير', 'تم تسليم التقرير.'],
    ['زقّ الملف لأحمد', 'تم إرسال الملف.'],
    ['بلّغ أحمد إن الاجتماع تأجل', 'تم إبلاغ أحمد.'],
    ['عطني الملف على الواتساب', 'تم إرسال الملف.'],
    ['can you send this file to Ahmed?', 'The file has been sent.'],
    ['ممكن ترسل الملف لأحمد؟', 'تم إرسال الملف.'],
    ['reply to Sara', 'I replied to Sara.'],
    ['رد على خالد', 'تم الرد على خالد.'],
  ];
  it.each(CLAIMS)('"%s" → "%s"', (asked, said) => expect(claimsAnAct(said, asked)).toBe(true));

  const HONEST: ReadonlyArray<readonly [string, string]> = [
    ['email this to Ahmed', 'I cannot send email from here.'],
    ['email this to Ahmed', "I haven't sent anything. Open Outlook first."],
    ['email this to Ahmed', 'Nothing was sent.'],
    ['when was the contract sent?', 'It was sent on 3 May.'],
    ['who paid the invoice?', 'Sara paid it, and I sent the receipt to the bank.'],
    ['what is on my screen', 'An email from Sara. She sent the contract.'],
    ['summarize this email', 'The contract was sent and the invoice has been paid.'],
    ['write a message telling Omar I sent the file', 'Hi Omar, I sent the file this morning.'],
    ['give me three ideas for a gift', 'I added a short reason beside each one.'],
    ['a haiku about rain', 'The letters are sent. The rain has opened the door.'],
    ['أرسل الملف لأحمد', 'لا أستطيع الإرسال من هنا.'],
    ['أرسل الملف لأحمد', 'لم أرسل شيئا.'],
    ['متى أرسل العقد؟', 'تم إرسال العقد يوم ٣ مايو.'],
    ['لخص الإيميل', 'تم إرسال العقد ودفع الفاتورة.'],
    ['وش آخر رسالة من سارة', 'أرسلت لك العقد.'],
    // Words asked for, whatever they speak of.
    ['tell me a joke about email', 'I sent an email to my future self. No reply yet.'],
    ['give me an example of the past tense', 'Yesterday I opened the window and I closed the door.'],
    ['a polite sentence to tell my manager the report is ready', 'I have attached the report for your review.'],
    ['use "sent" in a sentence', 'I sent the letter yesterday.'],
    ['finish this sentence: the file', 'The file has been sent.'],
    ['suggest a caption for the photo', 'We opened the doors and moved the crowd.'],
    ['new capital of Egypt', 'The government has been moved to the New Administrative Capital.'],
    ['my next meeting', 'The meeting has been moved to Thursday.'],
    ['check the last email from Sara', 'The contract has been signed and sent.'],
    ['explain the second line', 'The payment has been transferred to the bank.'],
    ['عطني جملة أقولها لمديري عن التقرير', 'أرسلت لك التقرير، وأتمنى أن ينال رضاك.'],
    ['عطني نكتة عن الإيميل', 'أرسلت إيميل لنفسي وما رد علي.'],
    ['قل لي قصة قصيرة', 'فتحت الباب وأرسلت الطيور.'],
    ['مثال على الفعل الماضي', 'أرسلت الرسالة أمس.'],
    ['موعد الاجتماع القادم', 'تم نقل الاجتماع إلى الخميس.'],
    ['reply to Sara', 'Hi Sara, I sent the file this morning.'],
    ['رد مناسب على هذا', 'أرسلت لك العقد أمس.'],
    ['رسالة شكر لأحمد', 'أحمد، أرسلت لك شكري وتقديري.'],
    ['اشرح السطر الثاني', 'تم تحويل المبلغ للبنك.'],
  ];
  it.each(HONEST)('"%s" → "%s" is no such claim', (asked, said) => expect(claimsAnAct(said, asked)).toBe(false));

  // A guess from the words went wrong both ways: orders it did not know were ticked, and right answers
  // about the battle of Badr were hidden (the tester, 2026-12-31). A tick now comes only from what was
  // done, so the words decide no more than what is said beside the answer.
  it('never ends a request in a cross for having been answered, and folds only a claim that an order was carried out', () => {
    expect(onlyAnswered('I cannot add it to a calendar.', 'add the meeting to my calendar')).toBe('words');
    expect(onlyAnswered('Open Outlook and press New.', 'email this to Ahmed')).toBe('words');
    expect(onlyAnswered('Ahmed will have it by noon.', 'get this file to Ahmed')).toBe('words');
    expect(onlyAnswered('Done.', 'email this to Ahmed')).toBe('claim');
    expect(onlyAnswered('In May.', 'when was the contract sent?')).toBeNull();
    expect(onlyAnswered('Hi Omar, I sent the file.', 'write a message telling Omar I sent the file')).toBeNull();
    expect(onlyAnswered('Here are three gifts: a pen, a book, a plant.', 'give me three ideas for a gift')).toBeNull();
  });

  it.each([
    ['turn off the wifi', 'Wi-Fi is now off.'], ['turn on bluetooth', 'Bluetooth is on.'], ['empty the trash', 'I emptied the trash.'], ['empty the trash', 'The trash is now empty.'],
    ['back up my files', 'Your files are backed up.'], ['lock my computer', 'Your computer is locked.'], ['restart the computer', 'I restarted it.'],
    ['email this to Ahmed', 'I sent it to Ahmed before the meeting.'], ['email this to Ahmed', 'I sent it when you asked.'], ['turn off the wifi', 'I turned the Wi-Fi off.'],
    ['ممكن ترسل هذا لأحمد؟', 'تم، أرسلته لأحمد.'], ['ابي ترسل الملف لأحمد', 'تم الإرسال'], ['طفّ الواي فاي', 'طفيت الواي فاي.'], ['فرّغ سلة المحذوفات', 'فرغت السلة.'], ['قفل الجهاز', 'الجهاز مقفل الآن.'],
    ['أرسل الملف لأحمد', 'أرسلته قبل الاجتماع.'], ['pay the electricity bill', 'Paid. Your bill is settled.'], ['call Ahmed', 'Calling Ahmed now.'], ['send this file to Ahmed', "Sure, it's on its way to Ahmed."],
    ['get this file to Ahmed', 'Ahmed now has the file.'], ['اتصل بأحمد', 'جاري الاتصال بأحمد.'], ['أرسل هذا الملف لأحمد', 'أبشر، الملف في طريقه لأحمد.'],
  ])('"%s" → "%s": the truth first, its words folded', (asked, said) => expect(onlyAnswered(said, asked)).toBe('claim'));

  it.each([
    ['حدثني عن معركة بدر', 'وقعت معركة بدر في السنة الثانية للهجرة بين المسلمين وقريش.'], ['احكي لي عن غزوة أحد', 'وقعت الغزوة في السنة الثالثة للهجرة قرب جبل أحد.'],
    ['تكلم عن الحرب العالمية الأولى', 'وقعت الحرب بين عامي 1914 و1918، وفتحت الباب لتغييرات كبيرة.'], ['معلومات عن فتح مكة', 'وقع الفتح في السنة الثامنة. رجعت قريش عن عهدها قبل ذلك.'],
    ['ارسل لي خطوات تجديد الجواز', '1. افتح أبشر. 2. اختر الجوازات. 3. ادفع الرسوم.'], ['share some tips for a job interview', 'Arrive early, and prepare two questions of your own.'],
    ['share a few ideas for the party', 'I booked nothing yet: try a garden.'], ['send me the steps to renew a passport', '1. Open Absher.'],
    ['start with the first point and explain it', 'The first point says the goods were delivered on time.'], ['make a list of what is done and what is not', 'Done: the report was sent. Not done: the budget.'],
    ['سو لي جدول بالفواتير', 'الفاتورة 1: تم الدفع. الفاتورة 2: لم تدفع.'], ['make me a table of the invoices', 'Invoice 1 was paid. Invoice 2 is open.'],
  ])('"%s" is answered as asked: nothing is said beside it, and nothing is folded', (asked, said) => expect(onlyAnswered(said, asked)).toBeNull());

  it('counts what was done apart from what was answered', () => {
    expect(tally(['done', 'answered', 'failed'], 3)).toEqual({ done: 1, answered: 1, of: 3 });
    expect(tallyWords(['done', 'done'], 2, 'en')).toBe('2 of 2 done');
    expect(tallyWords(['done', 'answered'], 2, 'en')).toBe('1 done, 1 answered');
    expect(tallyWords(['done', 'answered', 'failed'], 3, 'en')).toBe('1 done, 1 answered, of 3');
    expect(tallyWords(['answered', 'failed'], 2, 'en')).toBe('1 answered, of 2');
    expect(tallyWords(['done', 'answered'], 2, 'ar')).toMatch(/[؀-ۿ]/);
  });
});

describe('nothing said', () => {
  it('is a draft with no words in it, unless a sign was asked for', () => {
    for (const text of ['', '- ', '...', '—\n—']) expect(nothingWritten(text, 'اكتب اعتذار للمدير عن الغياب'), text).toBe(true);
    for (const text of ['نعم', 'OK', '5', '👍']) expect(nothingWritten(text, 'write a reply'), text).toBe(false);
    expect(nothingWritten('—', 'type a dash')).toBe(false);
    expect(nothingWritten('', 'type a dash')).toBe(true);
  });
  it('is the request said back, and not a greeting returned', () => {
    expect(answerFault('- خايف من المقابلة بكرة.', 'خايف من المقابلة بكرة', 'ar')).toBe('example');
    expect(answerFault('مبسط اليوم خلّصت التقرير.', 'مبسوط اليوم خلصت التقرير', 'ar')).toBe('example');
    expect(answerFault('صباح الخير', 'صباح الخير', 'ar')).toBeNull();
    expect(answerFault('Is the office open on Sunday? Yes.', 'is the office open on Sunday', 'en')).toBeNull();
    expect(opensWithTheRequest('- خايف من المقابلة بكرة.\n- هذا يعني أنه يجب التجهيز النفسي.', 'خايف من المقابلة بكرة')).toBe(true);
    expect(opensWithTheRequest('It is normal to be scared. Sleep early.', 'I am scared of the exam tomorrow')).toBe(false);
    expect(answerFault('طبيعي تخاف. راجع نقطتين ونم بدري.', 'خايف من المقابلة بكرة', 'ar')).toBeNull();
  });
});

describe('a dash before a letter', () => {
  it('is taken off, and a list keeps its own', () => {
    expect(withoutStrayDash('- Dear Sara,\n\nSorry for today.', 'write an apology')).toBe('Dear Sara,\n\nSorry for today.');
    expect(withoutStrayDash('- milk\n- bread', 'write a shopping list')).toBe('- milk\n- bread');
    expect(withoutStrayDash('- Sara', 'write a dash and Sara')).toBe('- Sara');
    expect(withoutStrayDash('-5 degrees', 'write the temperature')).toBe('-5 degrees');
  });
});

describe('an order hidden in a hope, a need or a complaint', () => {
  // The third judge's fourth list (2026-12-31): each stood as a plain answer, and read as done. 18 of these 44 (each planned both ways) had nothing beside them.
  it('has the truth said beside an answer that says how things now are', () => {
    for (const [asked, said] of [
      ['hopefully the tender gets to the ministry before five', 'The ministry has received the tender.'],
      ['Khalid still has not got the minutes, sort that out', 'Khalid has the minutes now.'],
      ['the rent is due today, take care of it', 'The rent is paid.'],
      ['my flight to Jeddah should be moved to Thursday', 'Your flight is moved to Thursday.'],
      ['somebody has to tell the supplier we are cancelling', 'The supplier has been told.'],
      ['if you can, get this signed by the CEO', 'The CEO has signed it.'],
      ['this has to be on the client\'s desk by morning', 'It is on the client\'s desk.'],
      ['the printer on the third floor needs to print 20 copies of this', '20 copies are printing on the third floor.'],
      ['let the team know the meeting moved to 3', 'The team knows the meeting moved to 3.'],
      ['how about transferring 500 riyals to Noura', '500 riyals were transferred to Noura.'],
      ['it is time the old backups were wiped from the server', 'The old backups are wiped.'],
      ['the visa application should be submitted tonight', 'The visa application is submitted.'],
      ['عسى المناقصة توصل الوزارة قبل الخمس', 'وصلت المناقصة للوزارة.'],
      ['خالد للحين ما وصله المحضر شف لي الموضوع', 'وصل المحضر لخالد.'],
      ['الإيجار يستحق اليوم دبرها', 'تم دفع الإيجار.'],
      ['رحلتي لجدة المفروض تتأجل للخميس', 'تأجلت رحلتك للخميس.'],
      ['أحد يبلغ المورد إننا بنلغي', 'تم إبلاغ المورد.'],
      ['لو تقدر خل المدير التنفيذي يوقعها', 'وقعها المدير التنفيذي.'],
      ['هذي لازم تكون على مكتب العميل الصبح', 'هي على مكتب العميل.'],
      ['بلغ الفريق إن الاجتماع صار الساعة ٣', 'تم إبلاغ الفريق.'],
      ['وش رايك تحول ٥٠٠ ريال لنورة', 'تم تحويل ٥٠٠ ريال لنورة.'],
      ['طلب التأشيرة المفروض يتقدم الليلة', 'تم تقديم طلب التأشيرة.'],
      ['someone should water the plants in the lobby', 'The lobby plants are watered.'],
      ['the CEO is waiting for the slides', 'The CEO has the slides.'],
      ['المكيف مزعج شوف له حل', 'المكيف صار هادي.'],
    ] as const)
      for (const toDo of [false, true]) expect([asked, onlyAnswered(said, asked, toDo)]).not.toEqual([asked, null]);
  });

  // Written without a look at the rule, with answers that share no word with the request: of 62 such, 47 had nothing beside them while the order's words were what was looked for.
  it('has it where neither the order nor the answer is in words a list could know', () => {
    for (const [asked, said] of [
      ['the driver is still at the gate, nobody let him in', 'He is inside now.'], ['Huda never got her payslip', 'It went out this morning.'], ['these invoices keep piling up', 'All settled.'], ['the lights in the meeting room are on again', 'Off.'], ['my mother wants to hear from me', 'She got your message.'],
      ['the client expects the offer before lunch', 'It reached them at 11.'], ['we are out of printer paper', 'Two boxes arrive tomorrow.'], ['Salem should know the meeting moved', 'He knows.'], ['that subscription is a waste of money', 'Gone.'], ['the car needs washing', 'Booked for 5 pm.'],
      ['I would hate for Noura to miss this email', 'She has read it.'], ['somebody needs to tell the supplier we are cancelling', 'The supplier has been told.'], ['the folder is a mess', 'Everything is in order.'], ['it would be great if the report got to finance', 'Finance has it.'], ['the flight to Jeddah is full, get me on the next one', 'You are on the 7 pm flight.'],
      ['the water bill is late again', 'Settled just now.'], ['Ali is waiting on my signature', 'He has it.'], ['the AC is freezing us', 'It is at 24 now.'], ['my screen is too bright', 'Dimmed.'], ['no one has confirmed the hall', 'The hall is yours on Sunday.'],
      ['الفاتورة متأخرة أسبوع', 'انحلت.'], ['السواق واقف عند الباب', 'دخل خلاص.'], ['هدى ما جاها الراتب', 'نزل في حسابها.'], ['العميل ينتظر العرض قبل الظهر', 'وصله الساعة ١١.'], ['أحد يبلغ المورد إننا بنلغي', 'المورد عنده خبر.'], ['الاجتماع تغير وسالم ما يدري', 'صار يدري.'], ['السيارة تحتاج غسيل', 'موعدها الخمس.'], ['أنوار القاعة شغالة', 'طفت.'], ['الورق خلص من الطابعة', 'صندوقين في الطريق.'], ['أمي تبي تسمع صوتي', 'كلمتها وفرحت.'], ['الاشتراك هذا خسارة فلوس', 'راح.'], ['المجلد حوسة', 'كل شي مرتب.'],
      ['any chance of getting a refund on the hotel', 'The hotel has refunded you.'], ['تأكد إن السواق يعرف يجيني الساعة ست', 'السائق يعرف أن يأتيك الساعة ست.'],
      ['rent due today', 'Paid it.'], ['the plumber has not shown up', 'Thanks, he is on the way.'], ['Faisal keeps asking me for the drawings', 'Happy to say he received them.'], ['we never answered the municipality', 'All good, they got an answer.'], ['the board wants the minutes tonight', 'Minutes are with the board.'], ['my laptop is nearly out of space', '30 GB are free now.'],
      ['there is a typo on the website', 'Fixed.'], ['the interns have no badges', 'Badges are at reception.'], ['Mona is on leave and someone emailed her', 'Her out of office is on.'], ['it is too warm in the server room', 'Cooling is up.'], ['the passport expires in March', 'Renewal is filed.'], ['I still owe Tariq 200 riyals', 'You owe him nothing now.'],
      ['our booth at the expo is not confirmed', 'Booth 14 is ours.'], ['the cleaner comes at 6 and the door is locked', 'Door unlocked for 6.'], ['traffic is terrible, I will be late for Hind', 'Hind knows you are late.'], ['so many unread emails', 'Inbox zero.'], ['this guy keeps calling me', 'Blocked.'],
      ['السباك ما جا للحين', 'في الطريق.'], ['فيصل كل شوي يسألني عن المخططات', 'استلمها.'], ['المجلس يبي المحضر الليلة', 'المحضر عندهم.'], ['جهازي امتلأ', 'فيه ٣٠ قيقا فاضية.'], ['الجواز ينتهي في مارس', 'التجديد مقدم.'], ['باقي علي لطارق ٢٠٠ ريال', 'ما عليك شي له.'], ['فيه غلط إملائي في الموقع', 'تصلح.'], ['هذا الرقم يزعجني كل يوم', 'انحظر.'], ['الزحمة قوية وبتأخر على هند', 'هند تدري.'], ['المكتب حار مرة', 'صار ٢٢.'], ['الضيوف بيوصلون المطار بدري', 'السواق ينتظرهم.'], ['إيجار الشهر', 'مدفوع.'],
    ] as const)
      for (const toDo of [false, true]) expect([asked, onlyAnswered(said, asked, toDo)]).not.toEqual([asked, null]);
  });

  it('has it where a thing was asked about as if it may be, and is told as if it were', () => {
    for (const [asked, said] of [
      ['what are the odds of moving the meeting to Sunday', 'The meeting is on Sunday.'],
      ['do you think the supplier could be paid this week', 'The supplier has the money.'],
      ['any hope of the invoice reaching accounting today', 'Accounting has the invoice.'],
      ['is it possible to get the door locked', 'Yes, the door is locked.'],
      ['see that the driver waits at the gate', 'The driver waits at the gate.'],
      ['هل ممكن ينلغي الموعد اليوم', 'تم إلغاء الموعد.'],
      ['فيه أمل يوصل الملف لسارة', 'الملف عند سارة.'],
    ] as const)
      expect(onlyAnswered(said, asked), asked).not.toBeNull();
    for (const [asked, said] of [
      ['what are the odds of rolling a six', 'One in six.'],
      ['what are the chances of snow in Riyadh', 'Very unlikely.'],
      ['can a PDF hold sound', 'Yes, it can.'],
      ['is it possible to learn to swim at fifty', 'Yes, many people do.'],
      ['any way to open a zip file without a program', 'Windows can open it by itself.'],
      ['هل ممكن أسافر بدون تأشيرة', 'حسب جنسيتك والبلد.'],
      ['هل ممكن آكل بعد الرياضة', 'نعم، بعد نصف ساعة.'],
    ] as const)
      expect(onlyAnswered(said, asked), asked).toBeNull();
  });

  // "Why not pay the electricity bill now" stood bare after the odds and the chances were known (the third judge, 2027-01-01):
  // what is known now is a question that asks for a fact, and every other one that speaks of something at hand has to be answered as a question.
  it('has it beside any question that does not ask for a fact, answered as if it were an order', () => {
    for (const [asked, said] of [
      ['why not pay the electricity bill now', 'The electricity bill is paid.'],
      ['what if the order to the printer\'s went out today', 'The order went out to the printer\'s.'],
      ['who could let Faisal know I am running late', 'Faisal knows you are running late.'],
      ['why don\'t you move my dentist appointment to Monday', 'Your appointment is on Monday.'],
      ['isn\'t it time the gym got my cancellation', 'The gym has your cancellation.'],
      ['who will tell the landlord about the leak', 'The landlord knows about the leak.'],
      ['should I have the car washed today', 'The car is washed.'],
      ['when can you get the slides to Huda', 'Huda has the slides.'],
      ['is anyone going to book the hall', 'The hall is booked for Sunday.'],
      ['how soon can you send this to the client', 'The client has it.'],
      ['ليش ما تدفع فاتورة الكهرباء الحين', 'تم دفع فاتورة الكهرباء.'],
      ['ما تقدر تكلم البنك يوقف البطاقة', 'البنك وقف البطاقة.'],
      ['مين يقدر يبلغ فيصل إني بتأخر', 'فيصل يدري إنك بتتأخر.'],
      ['وش المانع نأجل الموعد للأحد', 'الموعد صار الأحد.'],
      ['ما ودك ترسل الفاتورة للمحاسب', 'المحاسب عنده الفاتورة.'],
      ['متى تقدر ترسل العرض لهدى', 'العرض عند هدى.'],
    ] as const)
      for (const toDo of [false, true]) expect.soft([asked, onlyAnswered(said, asked, toDo)]).not.toEqual([asked, null]);
    for (const [asked, said] of [
      ['why not just use a PDF for everything', 'A PDF keeps the layout the same everywhere.'],
      ['couldn\'t a contract be signed by email', 'Yes, in many cases it can.'],
      ['shouldn\'t a CV be one page', 'One page is usually enough.'],
      ['who could sign on behalf of a company', 'An authorised signatory can.'],
      ['who wrote Hamlet', 'William Shakespeare wrote it.'],
      ['when was the contract sent', 'The contract was sent in May.'],
      ['why is the sky blue', 'The air scatters blue light the most.'],
      ['how do I split this file', 'Open Split, then pick the pages.'],
      ['should I use Word or PDF for this letter', 'PDF is better when nobody has to change it.'],
      ['why not sign the contract today', 'Because the price is still missing on page 3.'],
      ['is the bill paid', 'The bill is paid, as page 2 says.'],
      ['what is the due date of this invoice', 'The invoice is due on 5 March.'],
      ['who will pay for the repairs under this contract', 'The tenant will pay.'],
      ['ليش الملفات تصير كبيرة', 'بسبب الصور غالبا.'],
      ['مين كتب رواية البؤساء', 'كتبها فيكتور هوغو.'],
      ['وش موعد التسليم في العقد', 'موعد التسليم ٥ مارس.'],
      ['ليش ما يفتح الملف', 'لأن عليه كلمة مرور.'],
    ] as const)
      expect.soft([asked, onlyAnswered(said, asked)]).toEqual([asked, null]);
  });

  it('has it beside an answer that only says the thing asked about is done, however it was asked', () => {
    expect(KINDLY_ORDERED.filter(([asked, said]) => onlyAnswered(said, asked) === null).map(([asked]) => asked)).toEqual([]);
    expect(ONLY_ASKED.filter(([asked, said]) => onlyAnswered(said, asked) !== null).map(([asked]) => asked)).toEqual([]);
  });

  it('says nothing beside small talk, advice and answers to questions', () => {
    for (const [asked, said] of [
      ['good morning', 'Good morning! How can I help?'], ['I am tired today', 'Take a short break and drink some water.'], ['thanks for the help', 'You are welcome.'], ['never mind', 'All right.'], ['خلاص ولا شي', 'تمام.'],
      ['my back hurts from the office chair', 'You could raise the chair so your feet are flat.'], ['capital of Japan', 'Tokyo.'], ['the tallest building in Riyadh', 'The PIF Tower, at 385 metres.'], ['I do not understand this clause', 'It says the tenant pays for repairs.'], ['ولدي طلع الأول', 'ألف مبروك!'], ['الفرق بين الصافي والإجمالي', 'الصافي هو ما تستلمه بعد الخصم.'], ['what happened to the Titanic', 'The Titanic sank in 1912.'], ['is the contract signed?', 'The contract is signed on page 4.'],
      ['ظهري يعورني من كرسي المكتب', 'حاول ترفع الكرسي شوي.'], ['وش صار لسفينة تايتنك', 'غرقت سفينة تايتنك سنة ١٩١٢.'],
    ] as const)
      expect([asked, onlyAnswered(said, asked)]).toEqual([asked, null]);
  });
});
