import { describe, expect, it } from 'vitest';
import {
  MOST_STEPS,
  PLANNER_PROMPT,
  arrange,
  asksHow,
  asksToBeReminded,
  startsAsAReminder,
  asksToRemember,
  factOf,
  fileNamed,
  mightHoldSeveral,
  namesTool,
  needsWeb,
  planGrammar,
  plannerTurn,
  readPlan,
  settle,
  toolsNamed,
  toolCommand,
} from './agent';
import type { Step } from './agent';

const plan = (steps: unknown[]) => JSON.stringify({ steps });

describe('a file wanted smaller', () => {
  it('is Compress, however it is wanted', () => {
    for (const words of [
      'ابي الملف اصغر', 'الملف كبير ابي اصغره', 'ابغى الملف أخف شوي', 'الملف كبير على الايميل', 'الملف ثقيل مرة', 'خل الملف أصغر عشان أرسله', 'المستند كبير ممكن تصغره',
      'can you get this pdf under 5 MB', 'I need this document below 10 megabytes', 'the file must be under 5 MB', 'bring this pdf down to 3 MB', 'ابي الملف أقل من ٥ ميجا', 'خل الملف تحت 5 ميقا', 'نزل حجم الملف ل 5 ميجا',
      'can I have this at 2 MB', 'can this be 5 MB instead?', 'can you make this under 5 MB?', 'is there a way to have this file at 5 MB?', 'could you get it down to 3 megabytes?',
      'هل تقدر تخلي الملف أقل من ٥ ميجا؟', 'ممكن تخليه ٥ ميجا؟', 'تقدر تنزل حجم العقد إلى ٣ ميجا؟', 'ممكن يصير الملف تحت ٥ ميجا؟',
      'the file is too big to email', 'this PDF is too large', 'I need this pdf smaller', 'I want the file to be lighter',
    ])
      expect(toolCommand(words), words).toBe('compress');
  });
  it('stays Compress when the planner says so, and runs without being thought over again', () => {
    for (const words of ['الملف كبير ابي اصغره', 'the file is too big to email'])
      expect(settle([{ kind: 'tool', words, tool: 'compress' }]), words).toEqual([{ kind: 'tool', words, tool: 'compress' }]);
  });
  it('is not what is said of something else, or asked', () => {
    for (const words of [
      'ابي خط الملف اصغر', 'الملف كبير وش فيه', 'ليش الملف كبير', 'الملف كبير قسمه', 'ابي الأيقونات أصغر', 'ابي الحلقة اصغر', 'الملف ناقص',
      'can you email this 5 MB file to Sara?', 'هل ممكن ترسل الملف اللي حجمه ٥ ميجا لسارة؟', 'can this go over 5 MB?', 'can you tell me if this is under 5 MB?', 'can I upload this if the limit is 10 MB?', 'هل الملف أقل من ٥ ميجا؟', 'ممكن أرفع الملف والحد ١٠ ميجا؟',
      'is this file under 5 MB', 'the file is under 5 MB', 'how do I get this pdf under 5 MB', 'keep the pdf under 5 pages', 'get this file under the folder',
      'the file is too big to read in one day', 'I want the icons smaller', 'why is the file too big', 'the file is too big, split it', 'this document is too long',
    ])
      expect(toolCommand(words), words).not.toBe('compress');
  });
});

describe('the tool the words name, in everyday Arabic', () => {
  it('takes the password off where that is asked, and never puts one on instead', () => {
    for (const words of ['شيل الباسورد من الملف', 'فك الرقم السري', 'شيل الرقم السري', 'الغ حماية الملف', 'take the password off']) expect(toolCommand(words), words).toBe('unlock');
    for (const words of ['يرجى إزالة كلمة المرور من المستند', 'ابي الملف بدون كلمة سر', 'ابي الملف بدون باسورد', 'I want the file without a password']) expect(toolsNamed(words), words).toEqual(['unlock']);
  });
  it('puts one on where nobody is to open it without', () => {
    for (const words of ['ابي محد يفتح الملف بدون كلمة سر', 'ابي محد يفتح الملف إلا بكلمة سر', 'nobody should open this without a password', "i don't want anyone to open this without a password", 'لا ينفتح الملف بدون باسورد'])
      expect(toolsNamed(words), words).toEqual(['protect']);
    expect(toolCommand('اقفل الملف بالرقم السري')).toBe('protect');
  });
  it('joins files that are to be one, and makes one PDF of pictures', () => {
    for (const words of ['خل الملفات كلها في بي دي اف واحد', 'حط الملفين مع بعض', 'put these two files together', 'خلهم ملف واحد']) expect(toolCommand(words), words).toBe('combine');
    for (const words of ['الصق الملفين ببعض', 'I want one pdf out of these']) expect(toolsNamed(words), words).toEqual(['combine']);
    for (const words of ['ابي الصور هذي ملف واحد بي دي اف', 'حول الصور لبي دي اف واحد']) expect(toolsNamed(words), words).toEqual(['topdf']);
  });
});

describe('a file wanted as a PDF', () => {
  it('is To PDF, whoever is said to turn it, in Arabic too', () => {
    for (const words of [
      'ابي احول ملف وورد الى بي دي اف', 'أبي أحول ملف وورد إلى PDF', 'حول ملف الوورد إلى بي دي اف', 'ابغى احول اكسل الى بي دي اف', 'أحتاج أحول الصورة إلى بي دي اف', 'ودي أخلي ملف الوورد بي دي اف',
      'خل الوورد بي دي اف', 'نبي نحول العرض إلى بي دي اف', 'أريد تحويل ملف وورد إلى ملف بي دي اف', 'تحويل وورد الى بي دي اف', 'سو لي بي دي اف من ملف الوورد', 'طلع لي بي دي اف من هذا الملف',
      'عندي ملف وورد أبيه بي دي اف', 'أبي الوورد يصير بي دي اف', 'ابي هالصور تصير بي دي اف', 'احفظ الوورد كـ بي دي اف', 'نحتاج الوورد بصيغة بي دي اف', 'ابي نسخة بي دي اف من الوورد', 'لو سمحت حول لي هالوورد بي دي اف', 'عطني الاكسل بي دي اف', 'خل ملف الاكسل اللي فاتحه بي دي اف', 'وورد الى بي دي اف',
      'رجاءً حوّل التقرير من وورد إلى PDF', 'نبي الوورد بي دي اف قبل الاجتماع', 'بي دي اف من الصور لو سمحت',
      'can you make my excel a pdf', 'I want to turn a Word file into a PDF', 'I need this Word file as a PDF', 'I have a Word file, I want it as a PDF',
    ])
      expect(toolCommand(words), words).toBe('topdf');
  });
  it('is that tool too when the planner only says that something is to be done', () => {
    for (const words of ['نبي الوورد بي دي اف قبل الاجتماع', 'محتاج الباوربوينت يكون بي دي اف', 'صدّر الوورد كـ بي دي اف', 'بي دي اف من الصور لو سمحت', 'ممكن تحول لي الوورد بي دي اف؟', 'ودي أطلع بي دي اف من ملف الوورد هذا', 'I need the Word report as a PDF'])
      expect(settle([{ kind: 'do', words }]), words).toEqual([{ kind: 'tool', words, tool: 'topdf' }]);
    for (const words of ['اكتب ايميل لأحمد عن تحويل الوورد الى بي دي اف', 'أرسل البي دي اف لأحمد', 'خل زود يفتح البي دي اف', 'change the word total to sum'])
      expect(settle([{ kind: 'do', words }]).map((one) => one.tool), words).toEqual([undefined]);
  });
  it('is the other way round when the PDF is what there is', () => {
    for (const words of ['حول البي دي اف الى وورد', 'ابي احول بي دي اف الى وورد', 'أبي أحول ملف PDF إلى وورد', 'حول هذا الـ PDF إلى ملف وورد', 'طلع لي وورد من البي دي اف', 'سو لي وورد من هذا البي دي اف', 'ابي احول البي دي اف حق العقد الى وورد',
      'خل البي دي اف يصير وورد', 'حول لي هالبي دي اف وورد', 'عطني البي دي اف وورد', 'بي دي اف الى وورد', 'turn this PDF into a Word file']) expect(toolCommand(words), words).toBe('word');
    for (const words of ['حول البي دي اف الى اكسل', 'ابي احول البي دي اف لاكسل']) expect(toolCommand(words), words).toBe('excel');
    expect(toolCommand('حول البي دي اف صور')).toBe('images');
  });
  it('leaves what else is asked of a PDF to its own tool', () => {
    for (const [words, tool] of [['اضغط البي دي اف', 'compress'], ['ادمج ملفات البي دي اف', 'combine'], ['قسم البي دي اف', 'split'], ['احم البي دي اف بكلمة سر', 'protect'], ['وقع البي دي اف', 'sign'], ['طلع النص من البي دي اف', 'text'], ['لف البي دي اف', 'rotate'], ['خل البي دي اف أصغر', 'compress']] as const)
      expect(toolCommand(words), words).toBe(tool);
  });
  it('is not a PDF spoken of, asked about, opened or sent', () => {
    for (const words of [
      'خل ملفات بي دي اف تنفتح عند زود', 'وش معنى بي دي اف', 'كيف أحول ملف وورد إلى بي دي اف', 'افتح البي دي اف', 'أرسل البي دي اف لأحمد', 'ابي زود يفتح ملفات بي دي اف', 'الملف بي دي اف', 'عندي ملف بي دي اف', 'عندي بي دي اف أبيه أصغر',
      'البرنامج الافتراضي للبي دي اف', 'سو لي ملخص من البي دي اف', 'حول لي المبلغ', 'خل البي دي اف يفتح بزود دايم', 'اكتب ايميل لأحمد عن تحويل الوورد الى بي دي اف', 'ابي أرسل الوورد والبي دي اف لأحمد', 'الملف وورد مو بي دي اف', 'عندي وورد وبي دي اف',
      'حول البي دي اف لأحمد', 'حط الصورة في البي دي اف', 'سوي لي جدول من البي دي اف', 'ابي ارسل ملف بي دي اف لسارة', 'is it a Word file or a PDF',
    ])
      expect(toolCommand(words), words).not.toBe('topdf');
  });
});

describe("Ask ZOOD's planner", () => {
  it('sees when a message may hold more than one thing', () => {
    expect(mightHoldSeveral('compress this and tell me the capital of Japan')).toBe(true);
    expect(mightHoldSeveral('صغر الملف وبعدين حوله وورد')).toBe(true);
    expect(mightHoldSeveral('وش عاصمة اليابان؟ وكم فرق الساعة بينا وبينهم؟')).toBe(true);
    expect(mightHoldSeveral('find my contract, then email it')).toBe(true);
    // A single plain command goes the way it always has.
    expect(mightHoldSeveral('rotate it')).toBe(false);
    expect(mightHoldSeveral('compress this file')).toBe(false);
    expect(mightHoldSeveral('احمه بكلمة سر')).toBe(false);
  });

  it('puts each part back where its words stand in the message', () => {
    const words = 'turn on dark mode and then summarise this document';
    const steps = readPlan(
      plan([
        { words: 'turn on dark mode', kind: 'do' },
        { words: 'summarise this document', kind: 'answer' },
      ]),
      words,
    );
    expect(steps).toEqual([
      { kind: 'do', words: 'turn on dark mode' },
      { kind: 'answer', words: 'summarise this document' },
    ]);
  });

  it('takes an Arabic part with the «و» that joins it left off, and leaves a word that begins with one alone', () => {
    const words = 'شغل الوضع الليلي ولخص لي الملف ووش الطقس اليوم';
    const steps = readPlan(
      plan([
        { words: 'شغل الوضع الليلي', kind: 'do' },
        { words: 'لخص لي الملف', kind: 'answer' },
        { words: 'وش الطقس اليوم', kind: 'web' },
      ]),
      words,
    );
    expect(steps?.map((step) => step.words)).toEqual(['شغل الوضع الليلي', 'لخص لي الملف', 'وش الطقس اليوم']);
  });

  it('reads a tool and a file with what they are', () => {
    const steps = readPlan(
      plan([
        { words: 'compress these files', kind: 'tool', tool: 'compress' },
        { words: 'put it in Excel', kind: 'file', type: 'excel' },
        { words: 'bogus', kind: 'tool', tool: 'explode' },
      ]),
      'compress these files and put it in Excel',
    );
    expect(steps).toEqual([
      { kind: 'tool', words: 'compress these files', tool: 'compress' },
      { kind: 'file', words: 'put it in Excel', file: 'excel' },
    ]);
  });

  it('never drops what the model left out when it asks for something', () => {
    // The joke was copied into no part: it becomes a question of its own.
    const steps = readPlan(
      plan([{ words: 'open settings, make the voice a man\'s voice,', kind: 'do' }]),
      "open settings, make the voice a man's voice, and tell me a joke",
    );
    expect(steps).toEqual([
      { kind: 'do', words: 'open settings' },
      // One of ZOOD's own settings stands alone, so it is a part of its own.
      { kind: 'do', words: "make the voice a man's voice" },
      { kind: 'answer', words: 'tell me a joke' },
    ]);
    // A second question the model left out is a question too.
    expect(
      readPlan(plan([{ words: 'وش عاصمة اليابان؟', kind: 'answer' }]), 'وش عاصمة اليابان؟ وكم فرق الساعة بينا وبينهم؟'),
    ).toEqual([
      { kind: 'answer', words: 'وش عاصمة اليابان؟' },
      { kind: 'answer', words: 'وكم فرق الساعة بينا وبينهم؟' },
    ]);
    // Words no rule knows stay with the part they were said beside: every word is in a part.
    const messy = 'um so like I need, uh, the thing where you make the PDF smaller, you know';
    expect(readPlan(plan([{ words: 'make the PDF smaller', kind: 'tool', tool: 'compress' }]), messy)).toEqual([
      { kind: 'tool', words: messy, tool: 'compress' },
    ]);
  });

  it('takes a part said over and over once, and parts that overlap apart', () => {
    const words = 'افتح الإعدادات وغير الصوت لصوت رجل';
    const again = { words: 'افتح الإعدادات', kind: 'do' };
    expect(readPlan(plan([again, again, again, again]), words)).toEqual([
      { kind: 'do', words: 'افتح الإعدادات' },
      // What the model never got to is still done.
      { kind: 'do', words: 'غير الصوت لصوت رجل' },
    ]);
    const steps = readPlan(
      plan([
        { words: 'compress this and rotate', kind: 'tool', tool: 'compress' },
        { words: 'rotate it', kind: 'tool', tool: 'rotate' },
      ]),
      'compress this and rotate it',
    );
    // The second part says where the second thing begins.
    expect(steps).toEqual([
      { kind: 'tool', words: 'compress this', tool: 'compress' },
      { kind: 'tool', words: 'rotate it', tool: 'rotate' },
    ]);
  });

  it('still places words a model without the grammar changed a little', () => {
    const steps = readPlan(
      plan([
        { words: 'Turn on Dark Mode', kind: 'do' },
        { words: 'summarize the document please', kind: 'answer' },
      ]),
      'turn on dark mode and summarise the document',
    );
    expect(steps?.[0]).toEqual({ kind: 'do', words: 'turn on dark mode' });
    expect(readPlan('not json', 'anything at all')).toBeNull();
    expect(readPlan(plan([]), 'anything at all')).toBeNull();
    expect(readPlan(plan([{ words: 'nothing of the message', kind: 'do' }]), 'compress this')).toBeNull();
  });

  it('holds the model to the words of the message', () => {
    const grammar = planGrammar('say "hi" ولخص الملف، وبعدين اطبعه');
    expect(grammar).toContain('root ::= "{\\"steps\\":["');
    // A word with a quote in it is the JSON text of that word.
    expect(grammar).toContain('"\\\\\\"hi\\\\\\""');
    // A part may begin after the joined «و», and end before the comma.
    expect(grammar).toContain('v2 ::= "لخص"');
    expect(grammar).toMatch(/w3 ::= \("الملف،" \(" " w4\)\? \| "الملف"\)/);
    expect(grammar).toContain('span ::= w0 | w1 | w2 | v2 | w3 | w4 | v4 | w5');
    // At most MOST_STEPS parts.
    expect(grammar.match(/\("," step\)\?/g)).toHaveLength(MOST_STEPS - 1);
    expect(plannerTurn('  two   spaces\nand a line ')).toBe('two spaces and a line');
    expect(PLANNER_PROMPT).toContain('"words"');
  });

  it('checks a label against the words it was given for', () => {
    const settled = settle([
      // "How do I…" is a question, whatever the model called it.
      { kind: 'tool', words: 'how do I compress this PDF', tool: 'compress' },
      // The words name no such tool.
      { kind: 'tool', words: 'لخص لي الملف', tool: 'word' },
      { kind: 'tool', words: 'صغر الملف', tool: 'compress' },
      // Asks to be told, not to be reminded later.
      { kind: 'remember', words: 'remind me what the notice period usually is in Saudi' },
      { kind: 'remember', words: 'ذكرني أجهز العرض' },
      // Nothing live in it.
      { kind: 'web', words: 'كم فرق الساعة بينا وبينهم' },
      { kind: 'web', words: 'وش الطقس اليوم في جدة' },
    ]);
    expect(settled.map((step) => step.kind)).toEqual(['answer', 'answer', 'tool', 'answer', 'remember', 'answer', 'web']);
    // The words say which file, whatever the model said.
    expect(settle([{ kind: 'file', words: 'put it in Excel', file: 'pdf' }])).toEqual([{ kind: 'file', words: 'put it in Excel', file: 'excel' }]);
    // The same tool twice is once.
    expect(settle([{ kind: 'tool', words: 'compress it', tool: 'compress' }, { kind: 'tool', words: 'make it smaller', tool: 'compress' }])).toHaveLength(1);
  });

  it('knows the words that bear a label out', () => {
    expect(asksHow('tell me how to sign it')).toBe(true);
    expect(asksHow('ابي اعرف كيف اوقع الملف')).toBe(true);
    expect(asksHow('sign it')).toBe(false);
    expect(namesTool('images', 'ابغى الشي ذاك اللي يخلي الصفحات صور')).toBe(true);
    expect(namesTool('protect', 'احمه بكلمة سر')).toBe(true);
    expect(namesTool('sign', 'summarise this')).toBe(false);
    expect(asksToRemember('remember that my manager is Khalid')).toBe(true);
    expect(asksToRemember('تذكر إن مديري اسمه خالد')).toBe(true);
    expect(asksToRemember('ذكرني وش قلنا أمس')).toBe(false);
    expect(needsWeb('search the web for the price of the iPhone 17')).toBe(true);
    expect(needsWeb('what is the capital of Japan')).toBe(false);
    expect(fileNamed('وسوّ لي ملف PDF فيه النتائج')).toBe('pdf');
    expect(fileNamed('وبعدين عرض بوربوينت')).toBe('powerpoint');
    expect(fileNamed('tell me a joke')).toBeNull();
    expect(factOf('remember that my manager is Khalid')).toBe('my manager is Khalid');
    expect(factOf('تذكر إن مديري اسمه خالد')).toBe('مديري اسمه خالد');
    expect(factOf('remind me to call the bank tomorrow at ten')).toBe('remind me to call the bank tomorrow at ten');
  });

  it('keeps a reminder with a moment or a matter in it: when I get home, about the rent', () => {
    for (const words of ['remind me when I get home to water the plants', 'remind me when we land', 'remind me if it rains to take the umbrella', 'remind me when the meeting ends to call Sara', 'ذكرني إذا وصلت البيت أسقي الزرع', 'ذكرني إذا جا أحمد'])
      expect([words, asksToBeReminded(words)]).toEqual([words, true]);
    for (const words of ['can you remind me on Sunday about the rent', 'please remind me about the summary tomorrow', 'remind me when I get home to water the plants', 'ممكن تذكرني بكرة عن الإيجار'])
      expect([words, startsAsAReminder(words)]).toEqual([words, true]);
    for (const words of ['remind me when the contract ends', 'remind me when I was hired', 'remind me if the lease is still valid', 'remind me what the rent is', 'ذكرني إذا كان العقد ساري', 'ذكرني متى ينتهي العقد'])
      expect([words, asksToBeReminded(words)]).toEqual([words, false]);
    for (const words of ['summarise this and remind me to send it', 'write a reminder about the rent', 'لخص هذا وذكرني أرسله']) expect([words, startsAsAReminder(words)]).toEqual([words, false]);
  });

  it('knows a reminder, which nothing in ZOOD gives, from a fact to keep', () => {
    // "Remind me tomorrow at 9" was ticked "Done, I'll remember that", and nothing would have spoken at 9 (the tester, 2026-12-31).
    for (const words of [
      'remind me tomorrow at 9 to call Sara', 'remind me to call the bank', "don't let me forget the meeting", 'and remind me to follow up on Thursday', 'give me a reminder in an hour', 'set a reminder for 5 pm to send the report', 'wake me up at 6', 'alert me when it is 5', "don't forget to call Sara at 9", 'remember to send it on Sunday',
      'ذكرني بعد ساعة', 'وذكرني أجهز العرض', 'ذكّرني بكرة الساعة 9 أكلم سارة', 'نبهني قبل الاجتماع', 'صحني الساعة ست', 'لا تخليني أنسى الموعد', 'لا تنسى تذكرني بالموعد',
    ])
      // Kept as a note without a model being asked: "wake me up at 6" came back with nothing written, and «نبهني الساعة خمس» was offered a setting (the judge's own tries).
      expect([words, asksToBeReminded(words), asksToRemember(words)]).toEqual([words, true, true]);
    // Said another way they went to the model, which wrote "Here is a notification for you in one hour" into the open window (the tester, 2026-12-31).
    for (const words of [
      'ping me in ten minutes', 'nudge me at 3', 'set a timer for 10 minutes', 'put a reminder on Sunday to pay', 'add a reminder: dentist, Tuesday 10 am', 'I need a reminder for the meeting', 'can you make me an alarm for 7', 'start a timer', 'tell me when it is 5', 'tell me in half an hour to leave', 'notify me tomorrow morning about the rent', 'remind Sara to send the contract', 'create an alert for the deadline', 'I want an alarm at 6 am',
      'حط منبه الساعة ٦', 'فكرني أكلم سارة بكرة', 'حط لي تذكير بكرة', 'سوي لي تنبيه بعد ساعة', 'قل لي الساعة خمسة أمشي', 'حط مؤقت عشر دقايق', 'ذكّر سارة ترسل العقد', 'أبغى تنبيه قبل الاجتماع', 'شغل المؤقت', 'اضبط المنبه على ستة', 'خبرني إذا صارت الساعة ثلاث', 'لا يفوتني موعد الدكتور بكرة', 'ممكن تذكرني بكرة',
    ]) {
      expect([words, asksToBeReminded(words)]).toEqual([words, true]);
      for (const kind of ['do', 'answer', 'remember'] as const) expect([words, settle([{ kind, words }])]).toMatchObject([words, [{ kind: 'remember' }]]);
    }
    for (const words of [
      'remember that my manager is Khalid', 'remember my car is a white Camry', "don't forget that I am allergic to nuts", 'note that the meeting is on Sunday', 'remind me what the notice period is', 'remember that Sara sends the reminders',
      'tell me about the timer in this phone', 'tell me when the war ended', 'what is a reminder', 'write a reminder to the team about the deadline', 'remind Sara that the contract is due', 'turn off notifications', 'explain how alarms work', 'tell me a story in ten lines', 'call me Abu Khalid',
      'قل لي كم الساعة', 'وش معنى تنبيه', 'اكتب تذكير للموظفين عن الدوام', 'خبرني عن الرياض', 'طف التنبيهات', 'قل لي نكتة',
      'تذكر إن مديري اسمه خالد', 'سجل عندك أن الاجتماع يوم الأحد', 'احفظ أن رقم جوالي 0500000000', 'لا تنسى إني نباتي', 'ذكرني وش قلنا أمس', 'تذكر إن سارة ترسل التذكيرات',
    ])
      expect([words, asksToBeReminded(words)]).toEqual([words, false]);
    for (const words of ['wake me up at 6', 'set a reminder for 5 pm to send the report', 'نبهني الساعة خمس', 'remind me in an hour']) expect(settle([{ kind: 'do', words }])).toMatchObject([{ kind: 'remember' }]);
  });

  it('does what is quick first, then searches, then answers every question at once', () => {
    const steps: Step[] = [
      { kind: 'answer', words: "what's the capital of Japan" },
      { kind: 'tool', words: 'compress this', tool: 'compress' },
      { kind: 'answer', words: 'how big is it now' },
      { kind: 'remember', words: 'remind me to send it' },
    ];
    expect(arrange(steps, 1)).toEqual([
      { kind: 'tool', words: 'compress this', tool: 'compress' },
      { kind: 'remember', words: 'remind me to send it' },
      { kind: 'answer', words: "what's the capital of Japan\nhow big is it now" },
    ]);
  });

  it('makes each file from the search or the answer said before it', () => {
    // Research, then a PDF, then a presentation: both files come from the search.
    expect(
      arrange(
        [
          { kind: 'web', words: 'research the best CRM systems' },
          { kind: 'file', words: 'make a PDF of it', file: 'pdf' },
          { kind: 'file', words: 'and a presentation', file: 'powerpoint' },
        ],
        0,
      ).map((step) => step.file ?? step.kind),
    ).toEqual(['web', 'pdf', 'powerpoint']);
    // A translation, kept as Word: the file follows the answer, after the quick things.
    expect(
      arrange(
        [
          { kind: 'answer', words: 'translate this page to Arabic' },
          { kind: 'file', words: 'save it as a Word file', file: 'word' },
          { kind: 'do', words: 'turn on dark mode' },
        ],
        0,
      ).map((step) => step.file ?? step.kind),
    ).toEqual(['do', 'answer', 'word']);
    // "Put it in Excel" after a search with no file selected is a file to make, not the PDF-to-Excel tool…
    expect(arrange([{ kind: 'web', words: 'search the price' }, { kind: 'tool', words: 'put it in Excel', tool: 'excel' }], 0)[1]).toEqual({
      kind: 'file',
      words: 'put it in Excel',
      file: 'excel',
    });
    // …and with a PDF selected it is the tool.
    expect(arrange([{ kind: 'web', words: 'search the price' }, { kind: 'tool', words: 'convert it to Excel', tool: 'excel' }], 1)[0]?.kind).toBe('tool');
    // A file with nothing before it to make it from: written first; a presentation asks its own questions.
    expect(arrange([{ kind: 'file', words: 'make a PDF about our leave policy', file: 'pdf' }], 0).map((step) => step.file ?? step.kind)).toEqual(['answer', 'pdf']);
    expect(arrange([{ kind: 'file', words: 'make a presentation about marketing', file: 'powerpoint' }], 0)).toEqual([
      { kind: 'do', words: 'make a presentation about marketing' },
    ]);
  });
});

/** The steps the island runs for a planner's reply (`exam.ts`), each as its kind and its words. */
function run(reply: unknown[], words: string, files = 0): string[] | null {
  const read = readPlan(plan(reply), words);
  if (!read) return null;
  return arrange(settle(read), files).map((step) => `${step.tool ? `tool:${step.tool}` : step.file ? `file:${step.file}` : step.kind} ${step.words}`);
}
const tool = (words: string, name: string) => ({ words, kind: 'tool', tool: name });
const part = (words: string, kind: string) => ({ words, kind });
const file = (words: string, type: string) => ({ words, kind: 'file', type });

describe('what the fresh exam questions taught the planner', () => {
  it('keeps a fact said with «احفظ لي ان», also when the model split it at its joining word', () => {
    const words = 'صغر الملف وبعدين حط عليه رقم سري واحفظ لي ان رقم ملف العميل ٤٤٥٥';
    const wanted = ['tool:compress صغر الملف', 'tool:protect حط عليه رقم سري', 'remember احفظ لي ان رقم ملف العميل ٤٤٥٥'];
    // The fact as one part…
    expect(run([tool('صغر الملف', 'compress'), tool('بعدين حط عليه رقم سري', 'protect'), part('احفظ لي ان رقم ملف العميل ٤٤٥٥', 'remember')], words, 1)).toEqual(wanted);
    // …and cut in two with «ان» left out, both halves called Protect.
    expect(run([tool('صغر الملف', 'compress'), tool('حط عليه رقم سري', 'protect'), tool('احفظ لي', 'protect'), tool('رقم ملف العميل ٤٤٥٥', 'protect')], words, 1)).toEqual(wanted);
    expect(asksToRemember('واحفظ لي ان رقم ملف العميل ٤٤٥٥')).toBe(true);
    expect(asksToRemember('احفظ لي الملف pdf')).toBe(false);
    expect(factOf('احفظ لي ان رقم ملف العميل ٤٤٥٥')).toBe('رقم ملف العميل ٤٤٥٥');
    expect(factOf('سجل لي أن موعد التسليم يوم الخميس')).toBe('موعد التسليم يوم الخميس');
    // "remind me" + "to" + "call the bank" is one reminder; "who do I send it to" ends where it ends.
    expect(run([part('remind me', 'remember'), part('call the bank at 3', 'do')], 'remind me to call the bank at 3')).toEqual(['remember remind me to call the bank at 3']);
    expect(run([part('who do I send it to', 'answer'), tool('compress this', 'compress')], 'who do I send it to compress this', 1)).toEqual([
      'tool:compress compress this',
      'answer who do I send it to',
    ]);
  });

  it('takes what a thing is together with what to do with it', () => {
    const arabic = 'هذي فاتورة مصورة اقرا النص اللي فيها وحولها وورد';
    // Said as two parts of the same tool, then a file with files selected: the scan is read, then converted.
    expect(run([tool('هذي فاتورة مصورة', 'ocr'), tool('اقرا النص اللي فيها', 'ocr'), file('حولها وورد', 'word')], arabic, 1)).toEqual([
      'tool:ocr هذي فاتورة مصورة اقرا النص اللي فيها',
      'tool:word حولها وورد',
    ]);
    // Said as two questions and the wrong tool.
    expect(run([part('هذي فاتورة مصورة', 'answer'), part('اقرا النص اللي فيها', 'answer'), tool('وحولها وورد', 'text')], arabic, 1)).toEqual([
      'tool:ocr هذي فاتورة مصورة اقرا النص اللي فيها',
      'tool:word وحولها وورد',
    ]);
    const english = 'this is a scanned invoice, read the text in it and then turn it into excel';
    expect(run([part('read the text in it', 'answer'), tool('turn it into excel', 'excel')], english, 1)).toEqual([
      'tool:ocr this is a scanned invoice, read the text in it',
      'tool:excel turn it into excel',
    ]);
    // The statement holds the fact; the command after it says what to do with it.
    expect(run([part('this is my new number 0555123456', 'answer'), part('remember it', 'remember')], 'this is my new number 0555123456 remember it')).toEqual([
      'remember this is my new number 0555123456 remember it',
    ]);
    expect(run([part('I have a meeting at 5', 'answer'), part('what should I prepare', 'answer')], 'I have a meeting at 5 what should I prepare')).toEqual([
      'answer I have a meeting at 5 what should I prepare',
    ]);
    // A statement that goes on to its own command is a part of its own.
    expect(run([part('this is my manager, send him an email', 'do'), tool('compress this', 'compress')], 'this is my manager, send him an email and compress this', 1)).toEqual([
      'do this is my manager, send him an email',
      'tool:compress compress this',
    ]);
    // Three words that state the thing and name the tool are a request, not small talk.
    expect(run([part('هالملف كبير صغره', 'answer')], 'هالملف كبير صغره', 1)).toEqual(['tool:compress هالملف كبير صغره']);
  });

  it('unlocks when a password is spoken of and taken away, and adds nothing on a statement', () => {
    const ramble = 'ok so uh this pdf has a password and I forgot, I mean I know it, just remove it please';
    expect(run([part(ramble, 'answer')], ramble, 1)).toEqual([`tool:unlock ${ramble}`]);
    expect(run([tool('remove it please', 'unlock')], ramble, 1)).toEqual([`tool:unlock ${ramble}`]);
    expect(run([part('هذا الملف عليه رقم سري وانا اعرفه بس شيله', 'answer')], 'هذا الملف عليه رقم سري وانا اعرفه بس شيله', 1)).toEqual([
      'tool:unlock هذا الملف عليه رقم سري وانا اعرفه بس شيله',
    ]);
    // "This PDF has a password" asks for nothing: Protect is never run on it.
    expect(run([tool('this pdf has a password', 'protect')], 'this pdf has a password', 1)).toEqual(['answer this pdf has a password']);
    expect(run([tool('هذا الملف عليه رقم سري', 'protect')], 'هذا الملف عليه رقم سري', 1)).toEqual(['answer هذا الملف عليه رقم سري']);
    expect(run([tool('هذا الملف حط عليه رقم سري', 'protect')], 'هذا الملف حط عليه رقم سري', 1)).toEqual(['tool:protect هذا الملف حط عليه رقم سري']);
    // What follows the statement is not the tool's own command.
    expect(run([part('this pdf has a password, add it to my notes', 'answer')], 'this pdf has a password, add it to my notes', 1)).toEqual([
      'answer this pdf has a password, add it to my notes',
    ]);
    expect(run([part('this is a sign that we should stop', 'answer')], 'this is a sign that we should stop', 1)).toEqual(['answer this is a sign that we should stop']);
  });

  it('never names a tool that adds for words that take away', () => {
    expect(toolsNamed('remove the watermark')).toEqual([]);
    expect(toolsNamed('take off the page numbers')).toEqual([]);
    expect(toolsNamed('شيل الترقيم من الملف')).toEqual([]);
    expect(toolsNamed('احذف التوقيع')).toEqual([]);
    expect(toolsNamed('add a watermark')).toEqual(['watermark']);
    expect(toolsNamed('delete it and add page numbers')).toEqual(['numbers']);
    // Taking a password away is a tool of its own.
    expect(toolsNamed('remove the password')).toEqual(['unlock']);
    expect(toolsNamed('عليه باسورد شيله')).toEqual(['unlock']);
    expect(toolsNamed('add a password and remove the last page')).toEqual(['protect']);
    expect(namesTool('ocr', 'get the text from this scanned page')).toBe(true);
  });

  it('converts the selected file when a file is named and nothing was written before it', () => {
    expect(arrange([{ kind: 'file', words: 'turn it into excel', file: 'excel' }], 1)).toEqual([{ kind: 'tool', words: 'turn it into excel', tool: 'excel' }]);
    expect(arrange([{ kind: 'file', words: 'حولها وورد', file: 'word' }], 2)).toEqual([{ kind: 'tool', words: 'حولها وورد', tool: 'word' }]);
    // With nothing selected, or with a subject to write about, the file is written.
    expect(arrange([{ kind: 'file', words: 'turn it into excel', file: 'excel' }], 0).map((step) => step.file ?? step.kind)).toEqual(['answer', 'excel']);
    expect(arrange([{ kind: 'file', words: 'make a word file about the benefits of exercise', file: 'word' }], 1).map((step) => step.file ?? step.kind)).toEqual(['answer', 'word']);
    // After an answer it is made from the answer, whatever is selected.
    expect(arrange([{ kind: 'answer', words: 'translate this page' }, { kind: 'file', words: 'save it as a word file', file: 'word' }], 1).map((step) => step.file ?? step.kind)).toEqual([
      'answer',
      'word',
    ]);
  });

  it('cuts a file, a signing and a sending out of what the model called one thing', () => {
    const translate = 'ترجم لي هالصفحة انجليزي وعطني اياها ملف وورد';
    expect(run([part(translate, 'answer')], translate)).toEqual(['answer ترجم لي هالصفحة انجليزي', 'file:word وعطني اياها ملف وورد']);
    const sign = 'وقع لي العقد وارسله للمحامي';
    expect(run([part(sign, 'do')], sign, 1)).toEqual(['tool:sign وقع لي العقد', 'do وارسله للمحامي']);
    expect(run([tool('compress this and send it to Khalid', 'compress')], 'compress this and send it to Khalid', 1)).toEqual(['tool:compress compress this', 'do send it to Khalid']);
    expect(run([part('read this page to me and print it', 'do')], 'read this page to me and print it')).toEqual(['do read this page to me', 'do print it']);
    // A password or a signature that is not a file's stays with the lane that reads one request.
    expect(run([part('change the password of my account', 'do')], 'change the password of my account', 1)).toEqual(['do change the password of my account']);
    expect(run([part('add my signature at the end of the email', 'do')], 'add my signature at the end of the email', 1)).toEqual(['do add my signature at the end of the email']);
  });

  it('reads spoken Arabic and words in front of the request', () => {
    // «وورد» is Word, not "and" before another word; «وترقم» is "and number".
    expect(run([tool('حول الملف وورد وترقم الصفحات', 'word')], 'حول الملف وورد وترقم الصفحات', 1)).toEqual(['tool:word حول الملف وورد', 'tool:numbers وترقم الصفحات']);
    expect(run([part('افتح الاعدادات وتطفي الوضع الليلي', 'do')], 'افتح الاعدادات وتطفي الوضع الليلي')).toEqual(['do افتح الاعدادات', 'do وتطفي الوضع الليلي']);
    expect(run([part('basically what I need is compress this file', 'answer')], 'basically what I need is compress this file', 1)).toEqual([
      'tool:compress basically what I need is compress this file',
    ]);
    // The last words of a part said again are no second part; the file's kind said after the file is the same file.
    expect(run([tool('احم الملف', 'protect'), file('الملف', 'pdf')], 'احم الملف', 1)).toEqual(['tool:protect احم الملف']);
    expect(
      run([part('search the web for the best laptops', 'web'), file('and put it in a file, Word', 'pdf')], 'search the web for the best laptops and put it in a file, Word'),
    ).toEqual(['web search the web for the best laptops', 'file:word put it in a file, Word']);
  });
});

describe("what the island's scripted run taught the planner", () => {
  it('takes a tool said with "this" between the verb and the file, in Arabic', () => {
    // «اضغط هذا الملف» was taken for a click, so its step waited on the wrong lane.
    expect(toolsNamed('اضغط هذا الملف')).toEqual(['compress']);
    expect(toolsNamed('صغّر هذا الملف')).toEqual(['compress']);
    expect(toolsNamed('صغر لي هذي الملفات')).toEqual(['compress']);
    expect(toolsNamed('ضغط هذا الملف')).toEqual(['compress']);
    expect(toolsNamed('رقّم هذه الصفحات')).toEqual(['numbers']);
    expect(toolsNamed('دور هذه الصفحة')).toEqual(['rotate']);
    expect(run([tool('اضغط هذا الملف', 'compress'), part('قل لي ما هي عاصمة اليابان', 'answer')], 'اضغط هذا الملف وبعدين قل لي ما هي عاصمة اليابان', 1)).toEqual([
      'tool:compress اضغط هذا الملف',
      'answer قل لي ما هي عاصمة اليابان',
    ]);
    // A click is still a click: no file is named, or it is clicked "on".
    expect(toolsNamed('اضغط هذا الزر')).toEqual([]);
    expect(toolsNamed('اضغط على هذا الملف')).toEqual([]);
    expect(toolsNamed('اضغط هذا')).toEqual([]);
    expect(toolsNamed('صغر هذا الخط')).toEqual([]);
  });
});
