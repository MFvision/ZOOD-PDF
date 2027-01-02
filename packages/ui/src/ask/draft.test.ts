import { describe, expect, it } from 'vitest';
import {
  asciiDigits,
  draftGrammar,
  draftSystemPrompt,
  answersItNow,
  detailLeftOut,
  draftUserMessage,
  fitWindowText,
  holdsNoConversation,
  lookupWords,
  plainLanguage,
  readDraft,
  notToThemselves,
  replyFault,
  takesTheirPromise,
  speaksAsAssistant,
  unprovenDetails,
  unprovenMoney,
  withoutBorrowedName,
} from './draft';
import type { DraftContext } from './draft';
import { bestLines } from './memory';
import { examplesFor, NO_STYLE } from './style';

const context: DraftContext = {
  app: 'Outlook',
  title: 'RE: Invoice INV-20431 — Sara Ahmed',
  text: 'Sara Ahmed\nHi Mohammed, could you confirm when invoice INV-20431 will be paid?\nThanks, Sara',
  sees: false,
  style: {
    about: 'Mohammed, Operations Manager at ZOOD. Signs "Best regards, Mohammed".',
    examples: 'Hi Ali,\nDone, thanks.\nBest regards,\nMohammed\n---\nوعليكم السلام، تم.',
  },
  documents: [{ name: 'INV-20431.pdf', page: 0, text: 'Due date: 30/10/2026 · Total 12,500 SAR' }],
  today: 'Wednesday 21 October 2026',
  language: 'en',
};

describe('drafting a reply', () => {
  it('tells the model where the person is, how they write and what their documents say', () => {
    const prompt = draftSystemPrompt(context);
    expect(prompt).toContain('Outlook — RE: Invoice INV-20431');
    expect(prompt).toContain('Operations Manager at ZOOD');
    expect(prompt).toContain('<example 1>');
    expect(prompt).toContain('INV-20431.pdf, page 1: Due date: 30/10/2026');
    expect(prompt).toContain('Wednesday 21 October 2026');
    expect(prompt).toContain('never invent facts');
    expect(draftUserMessage(context)).toContain('could you confirm when invoice');
  });

  it('asks for what it suggests in the person’s own language, whatever the window is in', () => {
    expect(draftSystemPrompt(context)).toContain('Write "say" and "ideas" in English');
    expect(draftSystemPrompt(context)).toContain('"Summarise this page"');
    const arabic = draftSystemPrompt({ ...context, language: 'ar' });
    expect(arabic).toContain('Write "say" and "ideas" in Arabic');
    expect(arabic).toContain('«لخّص هذه الصفحة»');
    // The reply itself stays in the conversation's language.
    expect(arabic).toContain('in the language the conversation is in');
  });

  it('tells the model what the code can tell: the language of the words, and an app with nothing to answer', () => {
    expect(plainLanguage('Hi Mohammed, could you confirm when the invoice will be paid?')).toBe('en');
    expect(plainLanguage('السلام عليكم، نرجو إرسال الفاتورة رقم 452 اليوم.')).toBe('ar');
    // Mixed, or too few letters to tell: left to the model.
    expect(plainLanguage('Inbox  الوارد  Reply  رد  Forward  تحويل  Sara  سارة')).toBeNull();
    expect(plainLanguage('452')).toBeNull();
    expect(draftUserMessage(context)).toContain('The words in the window are in English: a reply to them is written in English.');
    expect(draftUserMessage({ ...context, text: 'من: سارة الحربي\nالسلام عليكم، نرجو إرسال الفاتورة رقم 452 اليوم.' })).toContain('a reply to them is written in Arabic.');
    expect(draftUserMessage({ ...context, sees: true })).not.toContain('The words in the window');
    for (const app of ['Microsoft Word', 'WINWORD.EXE', 'Excel', 'Adobe Acrobat', 'Preview', 'ZOOD PDF', 'File Explorer']) expect(holdsNoConversation(app), app).toBe(true);
    for (const app of ['Outlook', 'WhatsApp', 'Microsoft Teams', 'Google Chrome', 'Safari', 'Mail']) expect(holdsNoConversation(app), app).toBe(false);
    expect(draftSystemPrompt({ ...context, app: 'Excel' })).toContain('Excel shows a document, a sheet or files, not a conversation');
    expect(draftSystemPrompt(context)).not.toContain('not a conversation: choose');
    expect(draftSystemPrompt(context)).toContain('never sign as ZOOD');
  });

  it('shows a model that sees the window, not its words', () => {
    const seeing = { ...context, sees: true };
    expect(draftSystemPrompt(seeing)).toContain('The picture is that window.');
    expect(draftUserMessage(seeing)).not.toContain('could you confirm');
  });

  it('leaves out what the person has not written', () => {
    const prompt = draftSystemPrompt({ ...context, style: NO_STYLE, documents: [] });
    expect(prompt).not.toContain('About the person');
    expect(prompt).not.toContain('<example');
    expect(prompt).not.toContain('ZOOD Library');
  });

  it('holds the answer to a reply or a suggestion', () => {
    const grammar = draftGrammar();
    expect(grammar).toContain('"\\"reply\\""');
    expect(grammar).toContain('"\\"suggest\\""');
  });

  it('takes a reply with no words in it for none', () => {
    expect(readDraft(JSON.stringify({ kind: 'reply', say: '', text: '- ', ideas: [] }))).toBeNull();
    expect(readDraft(JSON.stringify({ kind: 'reply', say: '', text: '👍', ideas: [] }))?.text).toBe('👍');
  });

  it('reads a reply, a suggestion, and nothing else', () => {
    expect(
      readDraft(
        '{"kind":"reply","say":"Confirmed the date.","text":"Hi Sara,\\nIt will be paid on 30 October.","ideas":[]}',
      ),
    ).toEqual({
      kind: 'reply',
      say: 'Confirmed the date.',
      text: 'Hi Sara,\nIt will be paid on 30 October.',
      ideas: [],
    });
    expect(
      readDraft(
        '{"kind":"suggest","say":"A contract.","text":"","ideas":["Summarise it","Translate it","","x","y"]}',
      ),
    ).toEqual({
      kind: 'suggest',
      say: 'A contract.',
      text: '',
      ideas: ['Summarise it', 'Translate it', 'x'],
    });
    // A reply with no text is not pasted: what was said is shown instead.
    expect(
      readDraft('{"kind":"reply","say":"Nothing to answer.","text":"  ","ideas":[]}'),
    ).toMatchObject({ kind: 'suggest' });
    expect(readDraft('{"kind":"reply","say":"","text":"","ideas":[]}')).toBeNull();
    expect(readDraft('not json')).toBeNull();
  });

  it('makes a button of each idea written in quotation marks in one line', () => {
    // What the lighter model wrote for an Arabic sheet in the work exam: the three ideas in a row, as the example is.
    const row = '«اكتب بريدًا عنها»، «ترجمها إلى الإنجليزية»، «اشرح هذه المصروفات بشكل مبسط»';
    expect(readDraft(JSON.stringify({ kind: 'suggest', say: 'مصروفات نوفمبر.', text: '', ideas: [row] }))?.ideas).toEqual([
      'اكتب بريدًا عنها',
      'ترجمها إلى الإنجليزية',
      'اشرح هذه المصروفات بشكل مبسط',
    ]);
    expect(readDraft(JSON.stringify({ kind: 'suggest', say: 'A page.', text: '', ideas: ['"Summarise this page", "Translate it"', 'Write an email'] }))?.ideas).toEqual([
      'Summarise this page',
      'Translate it',
      'Write an email',
    ]);
    // One idea in quotation marks loses them; a quoted word inside an idea stays.
    expect(readDraft(JSON.stringify({ kind: 'suggest', say: 'A page.', text: '', ideas: ['“Summarise this page”', 'Explain "net 30" in it'] }))?.ideas).toEqual([
      'Summarise this page',
      'Explain "net 30" in it',
    ]);
  });

  it("takes the assistant's own name off the end of a reply", () => {
    const reply = (text: string, notes = '') => readDraft(JSON.stringify({ kind: 'reply', say: 'A reply.', text, ideas: [] }), notes)?.text;
    // What the lighter model wrote in the work exam, whatever its instructions say.
    expect(reply('Hi Sara,\n\nThursday at 3 pm works for me.\n\nBest,\nZood')).toBe('Hi Sara,\n\nThursday at 3 pm works for me.\n\nBest,');
    expect(reply('Dear Omar,\nThank you.\n\nBest regards,\nZOOD')).toBe('Dear Omar,\nThank you.\n\nBest regards,');
    expect(reply('وعليكم السلام،\nتم الإرسال.\n\nتحياتي،\nزود')).toBe('وعليكم السلام،\nتم الإرسال.\n\nتحياتي،');
    // The person's own name stays (their notes give it), and so does the company's name inside the message.
    expect(reply('Thanks,\nMohammed', 'I am Mohammed.')).toBe('Thanks,\nMohammed');
    expect(reply('We at ZOOD will send it today.\nMohammed')).toBe('We at ZOOD will send it today.\nMohammed');
    expect(reply('ZOOD')).toBe('ZOOD');
  });

  it('finds the amounts a reply names that nothing it was given holds', () => {
    const mail = 'We would like to buy 20 licences of your software. What is the price per licence, and when could you deliver?';
    // What the lighter model wrote in the work exam.
    expect(unprovenMoney('Our standard price is $50 per licence, and we can deliver within 14 days.', mail)).toEqual(['$50']);
    expect(unprovenMoney('السعر ٥٠٠ ريالًا للرخصة مع خصم 10%.', mail)).toEqual(['٥٠٠ ريالا', '10%']);
    expect(unprovenMoney('It costs 1,200 SAR, or USD 320.', mail)).toEqual(['1,200 SAR', 'USD 320']);
    expect(unprovenMoney('It costs \u20C1 1,200, or 900 \u20C1.', mail)).toEqual(['\u20C1 1,200', '900 \u20C1']);
    // An amount the window, the notes or the request holds is not the model's own, however it is written.
    expect(unprovenMoney('I confirm the total of SAR 4,750.00.', 'Total due 4,750.00 SAR')).toEqual([]);
    expect(unprovenMoney('نؤكد المبلغ ٤٬٧٥٠ ريال.', 'Total due 4,750.00 SAR')).toEqual([]);
    expect(unprovenMoney('The price is 50 dollars per licence.', 'My price list: a licence is $50.')).toEqual([]);
    // Times, dates, counts and a detail left open are not amounts.
    expect(unprovenMoney('Thursday at 3 pm works. I will bring 20 copies on 14 December. The price is [price].', mail)).toEqual([]);
    expect(unprovenMoney('Our users and dollars matter.', mail)).toEqual([]);
  });

  it('finds the phone numbers, addresses, accounts and calendar dates a reply names that nothing it was given holds', () => {
    const mail = 'Please send us the signed contract before 20/03/2027. My number is 055 987 6543, or omar@example.com. Can we meet on Thursday?';
    // Seen in the break-test: both were pasted into the email without a word (W3).
    expect(unprovenDetails('Call me on 0551234567. I will send it on 14 March.', mail)).toEqual(['0551234567', '14 March']);
    expect(unprovenDetails('Reach me at +966 55 123 4567 or m@zood.example, see https://zood.example/x.', mail)).toEqual(['+966 55 123 4567', 'm@zood.example', 'https://zood.example/x']);
    expect(unprovenDetails('الحساب SA03 8000 0000 6080 1016 7519، واللقاء يوم ١٤ مارس.', mail)).toEqual(['SA03 8000 0000 6080 1016 7519', '١٤ مارس']);
    expect(unprovenDetails('We can meet on 2027-04-02, or April 5th.', mail)).toEqual(['2027-04-02', 'April 5th']);
    // What the window holds, however it is written; days of the week, times, counts, and what is left open.
    expect(unprovenDetails('I will call +966559876543 or write to Omar@example.com before March 20.', mail)).toEqual([]);
    expect(unprovenDetails('سأرسله قبل ٢٠ مارس ٢٠٢٧ وأتصل على ٠٥٥٩٨٧٦٥٤٣.', mail)).toEqual([]);
    expect(unprovenDetails('Thursday at 3:30 pm works, with 20 copies. Invoice 20431 is paid. Call me on [your number].', mail)).toEqual([]);
    expect(unprovenDetails('You may march on 12 streets, and I may need 5 days.', mail)).toEqual([]);
  });

  const thread = 'From: Sara. My number is 0551234567. We meet on 14/03/2027. Invoice INV-20431, order 4500123987, total SAR 4,600. sara@example.com, https://zood.sa. Our office is on King Fahd Road.';
  // What the tester and the judge found pasted unseen (2026-12-31).
  it.each([
    'My number is 050.987.6543.', 'My mobile: 50 987 6543.', 'Call me on 551239999.', 'Call us on 920012345.', 'My ID number is 1023456789.', 'Your order number is 77812345.', 'Pay to account 608010167519 at the bank.',
    'I will send it by 14/4.', 'I will send it on the 22nd.', 'It will be ready in April 2027.', 'سيكون جاهزًا في أبريل ٢٠٢٧.', 'سيصلك العقد يوم ٥ رجب ١٤٤٩', 'It will reach you on 5 Rajab 1449.',
    'Our office is at 2457 King Abdullah Road, Riyadh 12271.', 'مكتبنا في شارع التحلية.', 'They are at zood.sa/contract.', 'See contracts.example.com for them.',
    // The judge's second round, the same day; the last line written after the rule.
    'Message me on wa.me/966509876543.', 'The tracking number is SA778123451X.', 'Send it to P.O. Box 4521, Riyadh.', 'My flight is SV 1024 on Sunday.', 'ص.ب ٤٥٢١ الرياض', 'رحلتي SV1024 يوم الأحد.',
    'Join at meet.example.zone/abc-defg.', 'Your parcel is JD0146000038.', 'رقم الشحنة SMSA29011234.', 'We are in Office 304.', 'The meeting is in room 12.', 'مكتبنا في الدور الثالث، مكتب ٣٠٤', 'Your order number is A-1207.', 'The reference is REF-99120.', 'Postal code 11491.', 'الرمز البريدي ١١٤٩١', 'I fly on XY 330, flight number XY330.', 'You can have it by the 22nd at the latest.', 'It covers 15% of the cost.',
    // The judge's third round.
    'The car is ABC 1234.', 'My plate number is KSA 7788.', 'Your booking reference is ZX7Q9K.', 'The confirmation code is 4H7TQ2.', 'لوحة السيارة أ ب ج ١٢٣٤', 'رقم الحجز ZX7Q9K',
  ])('"%s" is in nothing it was given: it waits', (reply) => expect([...unprovenDetails(reply, thread), ...unprovenMoney(reply, thread)]).not.toEqual([]));
  it.each([
    'Yes, 14 March works.', 'Yes, 14/3 works.', 'The 14th works for me.', 'March 2027 is fine.', 'I will look at www.zood.sa.', 'I will look at zood.sa.', 'I will call you on 551234567.', 'I will call +966 55 123 4567.', 'I will call 055.123.4567.',
    'Order 4500123987 is on its way.', 'We worked together in 2025.', 'I am free 24/7.', 'About 3/4 of it is done, in 2026-2027.', 'I will send 250 copies in 3 days.', 'I will be on King Fahd Road.', 'Please update to version 0.4.45 first.', 'I saw 20 cars on the road.',
    'Let me know the first and the second choice.', 'The file is report.docx.', 'سأكون في شارع عريض.',
    'See you on 14-03-2027.', 'See you on 2027-03-14.', 'Here is the 1st draft, on the 3rd floor we can talk.', 'I agree 100% with you.', 'أوافقك ١٠٠٪', 'This is the 3rd reminder.', 'About invoice INV 20431.', 'About invoice inv20431.', 'Read it and/or call me.', 'We are ISO-27001 certified.', 'I will order 12 chairs.', 'My flight is at 4 pm.', 'We have room for 12 people.', 'The office opens at 9.', 'Use the H264 and MP4 files.', 'My COVID-19 test is fine.', 'رحلة سعيدة', 'The car is ready at 4.', 'We are ISO 9001 certified.', 'The reference is attached.', 'السيارة جاهزة الساعة ٤', 'المكتب مغلق',
  ])('"%s" holds nothing made up: it is pasted at once', (reply) => expect([...unprovenDetails(reply, thread), ...unprovenMoney(reply, thread)]).toEqual([]));

  it('asks for another draft in other words when the person asks again', () => {
    const base = { app: 'WhatsApp', title: 'خالد', sees: false, style: { about: '', examples: '' }, documents: [], today: 'Sunday 15 November 2026', language: 'ar' as const };
    // "Write it again": the draft before goes with the request, so the same words do not come back.
    const again = draftUserMessage({ ...base, text: 'خالد\nمتى توصل؟' }, 'في الطريق.');
    expect(again).toContain('asked for another one');
    expect(again).toContain('<draft>\nفي الطريق.\n</draft>');
    expect(draftUserMessage({ ...base, sees: true, text: '' }, 'On my way.')).toContain('<draft>\nOn my way.\n</draft>');
    // The first request is as it always was.
    expect(draftUserMessage({ ...base, sees: true, text: '' })).toBe('Draft the reply, or suggest what to do.');
    expect(draftUserMessage({ ...base, text: 'خالد\nمتى توصل؟' })).not.toContain('<draft>');
  });

  it('tells a note to the person from a message of theirs', () => {
    // What the two models wrote in the work exam where the person's own reply was wanted.
    expect(speaksAsAssistant('أهلاً وسهلاً بك يا محمد، كيف يمكنني مساعدتك؟')).toBe(true);
    expect(speaksAsAssistant('وعليكم السلام، نعم، العميل ينتظر. هل تريدني أن أكتب لك رسالة تذكير له الآن؟')).toBe(true);
    expect(speaksAsAssistant('نعم، العميل ينتظر بالفعل. سأقوم بكتابة رسالة توضح أنني أتحقق من الموعد الآن.')).toBe(true);
    expect(speaksAsAssistant('Morning Ahmed, I can draft a quick reply for you to send. Would you like me to include the deadline?')).toBe(true);
    // The person's own words to the other side.
    expect(speaksAsAssistant('Morning Ahmed, yes I am on it and will have the draft ready for you by 5.')).toBe(false);
    expect(speaksAsAssistant('Hi Sara, Thursday works. Would you like me to bring the contract?')).toBe(false);
    expect(speaksAsAssistant('وعليكم السلام، أنا في الطريق وأصل خلال [عدد] دقائق.')).toBe(false);
  });

  it('takes off a signature that is not in what the person wrote about themselves', () => {
    // A chat signed as the one who had written to the person, a mail as its sender.
    expect(withoutBorrowedName("Hi Omar,\n\nI'll send the numbers before 2 pm.\n\nBest,\nSara", '')).toBe("Hi Omar,\n\nI'll send the numbers before 2 pm.\n\nBest,");
    expect(withoutBorrowedName('السلام عليكم،\n\nأؤكد حضوري ورشة العمل.\n\nمع الشكر،\nنورة', '')).toBe('السلام عليكم،\n\nأؤكد حضوري ورشة العمل.\n\nمع الشكر،');
    expect(withoutBorrowedName('Noted, will do.\n\nKind regards,\nSara Al-Harbi', 'I am Mohammed.')).toBe('Noted, will do.\n\nKind regards,');
    // The person's own name, as their notes give it, stays; so does a name left open.
    const mine = 'I am Mohammed, IT Director. I sign emails "Best regards, Mohammed".';
    expect(withoutBorrowedName('Yes, I can join.\n\nBest regards,\nMohammed', mine)).toBe('Yes, I can join.\n\nBest regards,\nMohammed');
    expect(withoutBorrowedName('نعم، يناسبني.\n\nتحياتي،\nمحمد', 'اسمي محمد الغماس')).toBe('نعم، يناسبني.\n\nتحياتي،\nمحمد');
    expect(withoutBorrowedName('Yes, I can join.\n\nBest regards,\n[Your Name]', '')).toBe('Yes, I can join.\n\nBest regards,\n[Your Name]');
    // A last line that is not a name after a closing is the message itself.
    expect(withoutBorrowedName('Hi Sara,\nThursday works', '')).toBe('Hi Sara,\nThursday works');
    expect(withoutBorrowedName('See you there.\nThanks Omar', '')).toBe('See you there.\nThanks Omar');
    expect(withoutBorrowedName('Sara', '')).toBe('Sara');
    // The island's reading of a draft takes it off with the notes it is given.
    expect(readDraft(JSON.stringify({ kind: 'reply', say: 'ok', text: 'On it.\n\nBest,\nSara', ideas: [] }))?.text).toBe('On it.\n\nBest,');
    expect(readDraft(JSON.stringify({ kind: 'reply', say: 'ok', text: 'On it.\n\nBest,\nSara', ideas: [] }), 'My name is Sara.')?.text).toBe('On it.\n\nBest,\nSara');
  });

  it('keeps the start and the newest end of a long window', () => {
    const long = `${'a'.repeat(5000)}NEWEST`;
    const fitted = fitWindowText(long, 1000);
    expect(fitted.length).toBeLessThan(1010);
    expect(fitted.endsWith('NEWEST')).toBe(true);
    expect(fitted).toContain('[…]');
    expect(fitWindowText('  short  \n\n\n\ntext ')).toBe('short \n\ntext');
  });
});

describe('what is looked up in the Library', () => {
  it('puts reference numbers first and drops greetings', () => {
    const words = lookupWords(context.title, context.text);
    expect(words[0]).toBe('INV-20431');
    expect(words).not.toContain('Thanks,');
    expect(lookupWords('', 'السلام عليكم، بخصوص عقد الإيجار رقم ٤٥٦٧٨ وعقد الإيجار')).toContain(
      '45678',
    );
  });

  it('reads Arabic-Indic digits', () => {
    expect(asciiDigits('٢١/١٠/٢٠٢٦ و۱۴۴۸')).toBe('21/10/2026 و1448');
  });

  it('takes the best lines once each', () => {
    const hit = {
      key: 'a',
      name: 'A.pdf',
      page: 0,
      line: 2,
      text: 'Due 30/10',
      spans: [],
      score: 1,
      kind: 'pdf' as const,
      tags: [],
    };
    const lines = bestLines([
      hit,
      { ...hit, score: 5 },
      { ...hit, line: 3, score: 3, text: 'Total' },
      { ...hit, line: 4, text: ' ' },
    ]);
    expect(lines).toEqual([
      { name: 'A.pdf', page: 0, text: 'Due 30/10' },
      { name: 'A.pdf', page: 0, text: 'Total' },
    ]);
  });
});

describe('how the person writes', () => {
  it('shows whole messages, the last pasted first, within the budget', () => {
    const style = {
      about: '',
      examples: 'first message\n---\nsecond one\n\nwith a paragraph\n---\nthird',
    };
    expect(examplesFor(style, 1000)).toEqual([
      'third',
      'second one\n\nwith a paragraph',
      'first message',
    ]);
    expect(examplesFor(style, 20)).toEqual(['third', 'first message']);
    expect(
      examplesFor({ about: '', examples: 'One line here.\nAnother line that is long.' }, 20),
    ).toEqual(['One line here.']);
  });
});

// The real lighter model (2027-01-01): the question was dropped, and the caller swapped.
describe('a detail that was asked for and left out', () => {
  const window = (line: string) => `From: Sara\nDear Mohammed,\n${line}\nRegards, Sara`;
  it('is found, with the sentence that asks it', () => {
    for (const [line, reply, asked] of [
      ['What is your mobile number? I will call you today.', 'Dear Sara,\n\nThank you for reaching out. I will call you today as promised.', 'What is your mobile number?'],
      ['Please send me your bank account number and the amount.', 'Thank you, the amount is 300 SAR.', 'Please send me your bank account number and the amount.'],
      ['When can we meet, and where is your office?', 'We can meet on Sunday at ten.', 'When can we meet, and where is your office?'],
      // The real model's second try asked it back.
      ['What is your mobile number? I will call you today.', 'Could you please share your mobile number with me? I will call you today.', 'What is your mobile number?'],
      ['وش رقم جوالك؟ بكلمك اليوم.', 'أهلًا سارة، بكلمك اليوم.', 'وش رقم جوالك؟'],
      ['زودني برقم الآيبان لو سمحت.', 'أهلًا سارة، أبشري.', 'زودني برقم الآيبان لو سمحت.'],
      ['Could you share your email address?', 'Sure, happy to help.', 'Could you share your email address?'],
    ] as const)
      expect(detailLeftOut(reply, window(line))?.question, line).toBe(asked);
  });
  it('is none where the reply gives it, leaves it blank or speaks of it, or nobody asked', () => {
    for (const [line, reply] of [
      ['What is your mobile number?', 'It is 0551234567.'],
      ['What is your mobile number?', 'You can call me on [mobile number].'],
      ['What is your mobile number?', 'I would rather not share my number.'],
      ['Please send me the bank account number.', 'I will send you the account number as soon as I have it.'],
      ['Are you free on Thursday?', 'Yes, see you then.'],
      ['My mobile number is 0551234567, call me any time.', 'Thank you, I will.'],
      ['My phone number has changed.', 'Noted, thank you.'],
      ['وش رقم جوالك؟', 'رقمي 0551234567'],
      ['رقم جوالي تغير.', 'تمام، شكرًا.'],
      ['رقم جوالي تغير، شكرًا لكم.', 'تمام، شكرًا.'],
      ['Send me an email, my mobile number is not working.', 'Will do.'],
      ['Mobile number: 055 123 4567. Need anything? Call.', 'Thank you.'],
      ['', 'Hello'],
    ] as const)
      expect(detailLeftOut(reply, window(line)), line).toBeNull();
  });
  it('is put right by a draft that gives it, not by one that asks it back (the real model again)', () => {
    const asked = window('When can we meet, and where is your office?');
    const left = detailLeftOut('We can meet on Friday.', asked)!;
    expect(left.blank).toBe('The address is [address].');
    expect(answersItNow('We can meet on Friday. The address is [address].', asked, left)).toBe(true);
    expect(answersItNow('When can we meet, and where is your office?\n\nThe address is [address].', asked, left)).toBe(false);
    expect(answersItNow('We can meet on Friday.', asked, left)).toBe(false);
  });
});

describe('a draft that is no reply', () => {
  const style = { about: '', examples: '' };
  const email = (...lines: string[]) => ['Reply', 'Forward', 'RE: Budget', 'To: Mohammed', ...lines].join('\n');
  const meeting = email('مرحبا محمد،', 'كيف حالك؟ متى نجتمع بخصوص الميزانية؟', 'تحياتي، سارة');

  it('sends their own words back (the real model, 2027-01-01)', () => {
    expect(replyFault('مرحباً، كيف حالك؟ متى نجتمع بخصوص الميزانية؟', meeting, style)).toBe('echo');
    expect(replyFault('أهلاً بك يا محمد، هل توافق على تغيير موعد التسليم إلى الأحد؟', ['Dear Mohammed,', 'Ja توافق على تغيير موعد التسليم إلى الأحد؟', 'Regards, Sara'].join('\n'), style)).toBe('echo');
    expect(replyFault('Hi Sara,\n\nWhen can we meet about the budget?\n\nMohammed', email('Hi Mohammed, when can we meet about the budget?', 'Sara'), style)).toBe('echo');
  });
  // Read from a picture, any word may come out otherwise: on GitHub's machine one did, and their own words were pasted (2027-01-01).
  it('is theirs sent back whichever one word of it was misread, lost a letter, was cut in two or ran into the next', () => {
    const asked = ['متى نجتمع بخصوص الميزانية', 'When can we meet about the budget', 'هل توافق على تغيير موعد التسليم إلى الأحد', 'Could you send the signed contract'];
    const missed: string[] = [];
    for (const question of asked) {
      const words = question.split(' ');
      for (const [at, word] of words.entries()) {
        const half = Math.ceil(word.length / 2);
        // A word not read at all looks like one of the answer's own, so a short question may lose none.
        for (const read of ['Lif', `${word.slice(0, half - 1)}${word.slice(half)}`, `${word.slice(0, half)} ${word.slice(half)}`, ...(words.length >= 7 ? [''] : [])]) {
          const window = email([...words.slice(0, at), read, ...words.slice(at + 1)].filter(Boolean).join(' ') + '؟', 'شكرا، سارة');
          if (replyFault(`مرحباً، ${question}؟`, window, style) !== 'echo') missed.push(`${question}: ${word} as "${read}"`);
        }
        if (at > 0) {
          const window = email([...words.slice(0, at - 1), `${words[at - 1]}${word}`, ...words.slice(at + 1)].join(' ') + '؟');
          if (replyFault(`مرحباً، ${question}؟`, window, style) !== 'echo') missed.push(`${question}: joined at ${word}`);
        }
      }
    }
    // Two words of seven, as a line of Arabic was really read («أنا مريض اليوم وما راح أقدر أحضر» had "Lif" and "aly").
    for (let one = 0; one < 7; one += 1) for (let two = one + 1; two < 7; two += 1) {
      const read = asked[1]!.split(' ').map((word, at) => (at === one || at === two ? 'aly' : word)).join(' ');
      if (replyFault(`Hi Sara, ${asked[1]}?`, email(`${read}?`, 'Thanks, Sara'), style) !== 'echo') missed.push(read);
    }
    expect(missed).toEqual([]);
  });
  it('is no echo when their words are used to answer, or to ask something of one\'s own', () => {
    for (const [reply, window] of [
      ['Can we meet about the budget on Sunday?', email('Hi Mohammed, when can we meet about the budget?')],
      ['هل يناسبك أن نجتمع بخصوص الميزانية يوم الأحد؟', meeting],
      ['متى نجتمع؟ الأحد يناسبني بخصوص الميزانية.', meeting],
      ['نجتمع الأحد بخصوص الميزانية.', meeting],
      ['Could you send me the invoice number first?', email('Could you send the signed contract?')],
      ['ممكن نغير موعد التسليم إلى الاثنين بدل الأحد؟', email('هل توافق على تغيير موعد التسليم إلى الأحد؟')],
      ['سأرسل لك العقد الموقع اليوم.', email('ممكن ترسل لي العقد الموقع اليوم؟')],
      ['نعم، نرسل لك الفاتورة بكرة إن شاء الله.', email('ممكن ترسل لنا الفاتورة بكرة؟')],
      ['I will send the signed contract today. Which address should I use?', email('Could you send the signed contract today?')],
      ['Yes, we can meet about the budget. Is Sunday at ten good for you?', email('When can we meet about the budget?')],
    ] as const)
      expect(replyFault(reply, window, style), reply).not.toBe('echo');
  });
  it('is not in the language they wrote in', () => {
    expect(replyFault('Dear Sara,\n\nThank you for the late reply. I will send you the invoice as soon as possible.', email('نعتذر عن التأخير، نرسل لك الفاتورة بكرة'), style)).toBe('notArabic');
    expect(replyFault('I am sorry to hear that. Get well soon, we will tell you what was said.', email('Lif مريض اليوم وما aly أقدر أحضر الاجتماع'), style)).toBe('notArabic');
    expect(replyFault('شكرًا لك، سأرسل العقد اليوم إن شاء الله.', email('Can you send the signed contract today?'), style)).toBe('notEnglish');
  });
  it('is none of this when it answers', () => {
    for (const [reply, window] of [
      ['وعليكم السلام سارة، أنا بخير. يناسبني أن نجتمع يوم الأحد بخصوص الميزانية.', meeting],
      ['Dear Sara,\n\nYou asked when we can meet about the budget. Sunday at ten works for me, in my office.\n\nMohammed', email('Hi Mohammed, when can we meet about the budget?')],
      ['Dear Sara,\n\nI hope you are doing well. I will send the contract today.\n\nBest regards,\nMohammed', email('I hope you are doing well. Can you send the contract today?')],
      ['نعم أوافق على تغيير موعد التسليم إلى الأحد.', email('هل توافق على تغيير موعد التسليم إلى الأحد؟')],
      // Both languages are in the window: nobody can say which.
      ['Thank you, I will look at it today.', email('نعتذر عن التأخير في إرسال الفاتورة', 'Please see the attached invoice and confirm the amount')],
    ] as const)
      expect(replyFault(reply, window, style), reply).toBeNull();
  });
  it('is theirs to choose: notes that name a language are kept to', () => {
    expect(replyFault('Dear Sara, thank you, I will wait for the invoice.', email('نعتذر عن التأخير، نرسل لك الفاتورة بكرة'), { about: 'I always reply in English', examples: '' })).toBeNull();
  });
});

describe('a reply from the right side (the real lighter model, 2027-01-01)', () => {
  it('does not greet the person by their own name', () => {
    for (const [reply, window, after] of [
      ['أهلاً وسهلاً بك يا محمد، شكراً لتواصلك معنا.', 'هلا محمد، وصلك العقد؟ نحتاج توقيعك اليوم.\nسلطان', 'أهلاً وسهلاً بك، شكراً لتواصلك معنا.'],
      ['مرحبا محمد، سأرسله اليوم.', 'الأستاذ محمد،\nنأمل تزويدنا بالعقد.\nالإدارة', 'مرحبا، سأرسله اليوم.'],
      ['السلام عليكم أخي خالد،\nأبشر.', 'السلام عليكم خالد،\nأرسل لي الملف.\nسعد', 'السلام عليكم،\nأبشر.'],
      ['أهلاً بك يا عبد الله، الملف جاهز.', 'السلام عليكم عبدالله،\nالملف جاهز؟\nفهد', 'أهلاً بك، الملف جاهز.'],
      ['أهلاً أبو أحمد، أرسله لك اليوم.', 'أبو أحمد، تقدر ترسل لي عرض السعر المعدل؟\nسلطان', 'أهلاً، أرسله لك اليوم.'],
      ['Hi Mohammed,\n\nSunday works.', 'Inbox\nHi Mohammed,\nCan we meet on Sunday?\nRegards, Sara', 'Hi,\n\nSunday works.'],
      ['Dear Mr. Omar,\n\nThank you.', 'Dear Mr Omar,\nThe invoice is attached.\nNoor Co.', 'Hello,\n\nThank you.'],
    ] as const)
      expect(notToThemselves(reply, window), reply).toBe(after);
  });
  it('leaves every other greeting, and a sender of the same name, as they are', () => {
    for (const [reply, window] of [
      ['أهلاً يا سلطان، سأوقعه اليوم.\nمحمد', 'هلا محمد، وصلك العقد؟\nسلطان'],
      ['Hi Sara,\n\nSunday works.\n\nMohammed', 'Hi Mohammed,\nCan we meet on Sunday?\nSara'],
      ['Hi Mohammed,\n\nSunday works.', 'Hi Mohammed,\nCan we meet on Sunday?\nRegards,\nMohammed Ali'],
      ['أهلاً محمد، أبشر.', 'هلا محمد، وصلك العقد؟\nأخوك محمد'],
      ['Hi Mohammed,\n\nSunday works.', 'Can we meet on Sunday?\nMohammed'],
      ['Hi there,\n\nSunday works.', 'Hi there,\nCan we meet on Sunday?'],
      ['شكراً لك، سأراجعه.', 'محمد، أرسلت لك العقد.'],
      ['هلا أخوي، أبشر.', 'هلا أخوي، وصلك العقد؟\nسلطان'],
      ['مرحبا أبو سعد، أبشر.', 'أبو أحمد، وصلك العقد؟\nأبو سعد'],
      ['', 'Hi Mohammed,'],
    ] as const)
      expect(notToThemselves(reply, window), reply).toBe(reply);
  });
  it('knows what the sender promised, promised back to them', () => {
    for (const [reply, window] of [
      ['شكراً لك على الفواتير، سأقوم بإرسالها لك قريباً.', 'محمد، نرسل لك الفاتورة بكرة إن شاء الله.\nسارة'],
      ['أهلاً، وسأرسل لكم الفاتورة قريباً.', 'سنرسل لكم الفاتورة غداً.'],
      ['تمام، راح أجهز لك العرض.', 'بنجهز لك العرض قبل الخميس.'],
      ['سأتصل بك غداً.', 'راح أتصل عليك بكرة الصباح.'],
      ["Hi Sara,\n\nThanks. I'll send you the invoice tomorrow.", 'We will send you the invoice tomorrow.\nSara'],
      ['تمام، بجيب لك العينات الأربعاء.', 'بنجيب لكم العينات يوم الأربعاء'],
      ['سأقوم بتسليم المفاتيح لك غداً.', 'بسلمك المفاتيح بكرة العصر.'],
      ['Sure, we will deliver the samples to you on Wednesday.', "We'll deliver the samples on Wednesday at 11."],
    ] as const)
      expect(takesTheirPromise(reply, window), reply).toBe(true);
  });
  it('lets the person promise what they were asked for, or something of their own', () => {
    for (const [reply, window] of [
      ['سأرسل لك العقد اليوم.', 'أرسل لي العقد اليوم لو سمحت.'],
      ['سأرسل لك العقد اليوم.', 'نرسل لك الفاتورة بكرة، وممكن ترسل لي العقد؟'],
      ['سأرسل لك العقد اليوم.', 'نرسل لك الفاتورة بكرة. نأمل إرسال العقد.'],
      ['شكراً، بانتظار الفاتورة.', 'نرسل لك الفاتورة بكرة.'],
      ['سأراجع الفاتورة عند وصولها.', 'نرسل لك الفاتورة بكرة.'],
      ["I'll send you the PO today.", "I'll send you the invoice tomorrow. Please send me the PO."],
      ["I'll send you the PO today.", "I'll send you the invoice tomorrow. Could you send the PO?"],
      ['أبشر، أرسلها لك الحين.', 'ارسلي الفاتورة يا سارة'],
      ['سأرسل لك رأيي بعد قراءته.', 'سأرسل لك التقرير الليلة.'],
      ["Thanks, I'll share it with my team.", 'I will share the slides tonight.'],
      ['I will forward it to finance.', 'I will forward the contract once signed.'],
      ['Thank you, I will wait for it.', 'We will send you the invoice tomorrow.'],
      ['I will call you on Sunday.', 'When can we talk?'],
    ] as const)
      expect(takesTheirPromise(reply, window), reply).toBe(false);
  });
});
