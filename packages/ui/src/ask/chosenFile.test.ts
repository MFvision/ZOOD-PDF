import { describe, expect, it } from 'vitest';
import { asksOfAPaper, asksOfTheWorld, asksWhatItSays } from './chosenFile';

const CONTRACT = ['Contract.pdf'];

describe('a question about what a chosen file says', () => {
  it.each([
    'what is this contract about?', 'when does this contract end?', 'who signed this contract?', 'summarize this file',
    'does this invoice bill us for 500 MB?', 'what does it say about cancellation?', "what's in this file?", 'what is the total of this invoice?',
    'how much is the rent in this contract?', 'give me the key points of this document', 'explain this contract', 'translate this contract to Arabic',
    'is there a penalty clause in the contract?', 'what is the due date?', 'who are the parties?', 'does it mention a deposit?', 'read this file to me',
    'list the dates in this file', 'what does Contract.pdf say about rent?', 'what does contract say about rent?', 'is this contract signed?',
    'can you summarise the attached report?', 'tell me what this is about', 'tldr this', 'what are the payment terms in the contract?',
    'check this contract for mistakes', 'write a reply to this letter', 'how long is the notice period in this contract?', 'how many pages does this file have?',
    'when does it expire?', 'can the tenant leave early under this contract?', 'Summarise this in 3 points', 'please summarize it', 'what does the policy say about leave?',
    'does the contract need a stamp?', 'what is the total amount?', 'who is the landlord?', 'compare these two contracts', 'extract the names from this report',
    'is the contract valid?', 'why was this letter sent?', 'tell me if the contract mentions a 5 MB limit', 'what are the main points of the report',
    'could you tell me what this document says', 'how does this contract end?', 'give me a summary of this file', 'who is this letter from?', 'when is the invoice due?',
    'what did they agree on in this contract?', 'translate this to English', 'review this contract', 'what is this file about', 'is it signed?',
  ])('is one: %s', (words) => {
    expect(asksWhatItSays(words, CONTRACT)).toBe(true);
  });

  it.each([
    'وش يقول العقد عن الإلغاء؟', 'كم مبلغ العقد؟', 'لخص هذا الملف', 'لخصه', 'لخّص لي العقد', 'هل السياسة تمنع المرفقات فوق ١٠ ميجا؟', 'متى ينتهي العقد؟',
    'مين وقّع العقد؟', 'عن ماذا يتحدث هذا الملف؟', 'وش موضوع هذا الملف؟', 'ما هو موضوع العقد؟', 'اشرح لي هذا العقد', 'ترجم هذا الملف للإنجليزي', 'ترجمه للعربي',
    'هل فيه شرط جزائي في العقد؟', 'كم الإيجار؟', 'كم المبلغ الإجمالي؟', 'من هو المؤجر؟', 'وش فيه؟', 'وش مكتوب فيه؟', 'عطني أهم النقاط في هذا التقرير',
    'استخرج التواريخ من هذا الملف', 'كيف ينتهي العقد؟', 'اقرأ لي هذا الملف', 'هل العقد موقّع؟', 'ممكن تلخص لي الملف؟', 'تقدر تلخص الملف؟', 'متى تاريخ الاستحقاق؟',
    'كم مدة العقد؟', 'هل يسمح العقد بالتأجير من الباطن؟', 'وش ملخص هذا العقد؟', 'اكتب رد على هذا الخطاب', 'كم صفحة في هذا الملف؟', 'هل التأمين يشمل الأسنان في هذه الوثيقة؟',
    'كم مبلغ الفاتورة؟', 'أبي ملخص الملف', 'راجع العقد', 'قارن بين هذه الملفات', 'ما المطلوب في هذا الخطاب؟', 'لمن هذه الفاتورة؟', 'وش يقول Contract.pdf عن الإيجار؟',
  ])('is one in Arabic: %s', (words) => {
    expect(asksWhatItSays(words, CONTRACT)).toBe(true);
  });

  it.each([
    'how do I write a contract?', 'what is a contract?', 'how do I sign this file?', 'compress this file', 'turn it into Word', 'send this file to Ahmed',
    'rename this file', 'open this file', 'print this', 'how big is this file?', 'is this file under 5 MB?', 'what is the weather like in winter?', 'where is this file saved?',
    'how do I add a signature to this document?', 'how can I make this file smaller?', 'can you delete this file?', 'what can you do with this file?', 'what is the capital of Saudi Arabia?',
    'tell me a joke', 'what is the best contract for a freelancer?', 'when is Ramadan?', 'who is the king of Saudi Arabia?', 'what does indemnity mean in a contract?',
    'what type of file is this?', 'is this file open?', 'write an email to Ahmed about the meeting', 'what is the contract law in Saudi Arabia?', 'what is the policy of the US on visas?',
    'translate this to Arabic: good morning everyone, the meeting is at nine', 'write a contract for a driver', 'what is the deadline for filing VAT in Saudi Arabia?', 'what is the average salary of an engineer?',
    'merge these files', 'convert this pdf to excel', 'extract page 3 from this file', 'email this contract to Sara', 'what should I do with this file?', 'can this be under 5 MB?',
    'remind me to sign this contract', 'will my bank accept this 7 MB file?', 'move this file to Downloads', 'split this report', 'add a watermark to the contract', 'did I open this file?', 'thank you',
    'make the text bigger', 'open settings', 'summarize the news', 'explain photosynthesis', 'read my email', 'protect this file with a password', 'find my last invoice', 'what is the difference between a contract and an agreement?',
  ])('is not one: %s', (words) => {
    expect(asksWhatItSays(words, CONTRACT)).toBe(false);
  });

  it.each([
    'كيف أكتب عقد إيجار؟', 'كيف أوقع هذا الملف؟', 'ما هو العقد؟', 'وش الفرق بين العقد والاتفاقية؟', 'صغر هذا الملف', 'حوله وورد', 'ارسل الملف لأحمد', 'افتح هذا الملف', 'كم حجم الملف؟',
    'هل الملف أقل من ٥ ميجا؟', 'وين حفظت هذا الملف؟', 'هل تقدر ترسل الملف لأحمد؟', 'وش تقدر تسوي بهذا الملف؟', 'كم عدد سكان الرياض؟', 'متى العيد؟', 'اطبع هذا الملف', 'احذف الملف',
    'كم مدة عقد الإيجار في السعودية؟', 'متى تصبح الفاتورة الإلكترونية إلزامية؟', 'ادمج هذه الملفات', 'كيف أدمج الملفات؟', 'ذكرني أوقع العقد', 'اكتب لي رسالة شكر', 'هل الملف مفتوح؟', 'ما نوع هذا الملف؟',
    'انقل الملف إلى المستندات', 'احمِ الملف بكلمة سر', 'شكرا', 'وش أفضل عقد للمستقلين؟', 'عطني نكتة', 'ترجم «صباح الخير يا جماعة الخير» للإنجليزي',
  ])('is not one in Arabic: %s', (words) => {
    expect(asksWhatItSays(words, CONTRACT)).toBe(false);
  });

  it.each([
    "what are the obligations of the supplier in this agreement?", "how much do we owe on this invoice?", "which company is this invoice from?", "when was this contract signed?",
    "what did the auditor conclude in this report?", "is there anything about overtime in this policy?", "any penalties in this contract?", "does this lease allow pets?",
    "Can you explain what this document is about", "Give me a quick overview of this report", "what's the gist of this pdf", "what language is this document in?",
    "who wrote this report?", "what is the address in this letter?", "tell me the contract value", "what's the contract value?",
    "what is the invoice total?", "what is the invoice number?", "how much is this invoice?", "what's the salary in this offer?",
    "find the phone number in this file", "what is written on page 2 of this file?", "turn this contract into bullet points", "make a summary of this",
    "give me the summary", "is this contract good for me?", "are there any mistakes in this letter?", "does the agreement auto renew?",
    "when do I have to pay this invoice?", "when should I pay this?", "what should I know about this contract?", "what do I need to sign in this document?",
    "who is this contract between?", "did they sign the contract?", "is the rent included in the contract?", "what is the warranty period in the quotation?",
    "summarise contract.pdf in Arabic", "what's inside this?", "what does this file contain?", "tell me about this file",
    "tell me about this contract", "what's this contract for?", "what is this file?", "do we have to give 30 days notice under this lease?",
    "answer this letter", "does my contract say anything about remote work?", "what does page 3 say?", "what does clause 5 say?",
    "what is article 7 about?", "read me the first page", "write a summary of the report for my manager", "is the VAT number on the invoice correct?",
    "وش شروط الدفع في العقد؟", "من أطراف هذا العقد؟", "هل في العقد غرامة تأخير؟", "كم قيمة العقد؟",
    "كم قيمة الفاتورة؟", "كم علينا في هذي الفاتورة؟", "متى لازم ندفع الفاتورة؟", "ايش المكتوب في الملف؟",
    "وش في هذا الملف؟", "وش يتكلم عنه الملف؟", "عن ايش هالملف؟", "قل لي وش في الملف",
    "اعطني ملخص سريع لهذا التقرير", "وش أهم شي في هذا التقرير؟", "ممكن تشرح لي وش في هذا الخطاب؟", "مين مرسل هذا الخطاب؟",
    "هل هذا العقد ساري؟", "هل العقد منتهي؟", "كم راتبي في هذا العقد؟", "كم نسبة الخصم في العرض؟",
    "ماذا تقول الصفحة الثانية؟", "وش تقول المادة الخامسة؟", "سو لي ملخص للملف", "حط لي النقاط الرئيسية من التقرير",
    "هل يحق للمستأجر الإلغاء حسب العقد؟", "وش هذا الملف؟", "علمني عن هذا الملف", "هل هذي الفاتورة مدفوعة؟",
    "كم رقم الفاتورة؟", "وش رقم العقد؟", "وش اسم المورد في هذه الفاتورة؟", "متى تبدأ الإجازة حسب السياسة؟",
    "جاوب على هذا الخطاب",
  ])('is one, said otherwise: %s', (words) => {
    expect(asksWhatItSays(words, CONTRACT)).toBe(true);
  });

  it.each([
    "what is a lease?", "how do I end a contract early?", "what is the difference between an invoice and a receipt?", "write me an invoice template",
    "how do I convert this file to Word?", "which tool should I use for this file?", "can I open this on my phone?", "is ZOOD free?",
    "who are you?", "what can you do?", "what time is it in London?", "give me ideas for a team dinner",
    "show me how to sign this document", "put my signature on this contract", "fill this form with my details", "fill in this form",
    "sign this", "highlight the word rent in this file", "redact the names in this file", "delete page 3",
    "rotate this file", "number the pages of this report", "make this contract black and white", "lock this file",
    "what are the best practices for writing reports?", "how many days are in February?", "what is the total population of Saudi Arabia?", "draft a contract between me and a driver",
    "write a letter to the bank", "what is the price of gold?", "when is the deadline for zakat?", "who is the author of Don Quixote?",
    "what does NDA mean?", "explain what an NDA is", "translate good morning to Arabic", "what's the weather today?",
    "share this file with Ahmed", "copy this file to my desktop", "zip these files", "find files about rent",
    "where did I save the contract?", "open the contract", "turn on dark mode", "what is the legal notice period in Saudi law?",
    "can I add a password to this file?", "is it possible to merge these files?", "save this as Word", "convert the invoice to excel",
    "which of these files is the biggest?", "how many files did I select?", "why is this file so big?", "what is my phone number?",
    "what does the blue button do?", "كيف أكتب خطاب؟", "وش الفرق بين العقد والفاتورة؟", "كيف ألغي عقد الإيجار؟",
    "حول هذا الملف إلى وورد", "وقع هذا العقد", "حط توقيعي على العقد", "عبي هذا النموذج ببياناتي",
    "كم ملف محدد؟", "كم ملف اخترت؟", "ليش الملف كبير؟", "وش أكبر ملف فيهم؟",
    "وش عاصمة السعودية؟", "كم سعر الذهب؟", "اكتب عقد إيجار", "اكتب خطاب للبنك",
    "شارك الملف مع أحمد", "انسخ الملف", "وش تقدر تسوي؟", "مين أنت؟",
    "كم الساعة؟", "كم المسافة بين الرياض وجدة؟", "ما هي الفاتورة الضريبية؟", "متى ينتهي الدوام؟",
    "هل أقدر أدمج هذي الملفات؟", "رقم صفحات الملف", "احذف الصفحة الثالثة من الملف", "وش رقم جوالي؟",
  ])('is not one, said otherwise: %s', (words) => {
    expect(asksWhatItSays(words, CONTRACT)).toBe(false);
  });

  it.each([
    "how much is the security deposit?", "when does the warranty run out?", "who pays for maintenance?", "is there a late fee?",
    "do we get a discount?", "what is the delivery date?", "is there an arbitration clause?", "what's the notice period?",
    "can we renew the lease?", "who is responsible for insurance?", "what happens if I leave early?", "are utilities included?",
    "how many annual leave days do I have?", "is the deposit refundable?", "what is the PO number?", "when do we get paid?",
    "what's the supplier's address?", "does the contract renew automatically?", "what are the milestones?", "am I allowed to sublet?",
    "what's our liability?", "when was it signed?", "which law governs the contract?", "is overtime paid?",
    "what is the scope of work?", "anything I should worry about in the contract?", "كم العربون؟", "متى ينتهي الضمان؟",
    "مين يدفع الصيانة؟", "هل التأمين مشمول؟", "وش يصير إذا لغيت العقد؟", "كم فترة الإشعار؟",
    "كم راتبي؟", "هل فيه خصم؟", "متى موعد التسليم؟", "وش رقم الفاتورة؟",
    "كم باقي علينا؟", "هل يتجدد العقد تلقائي؟", "وش التزاماتنا؟", "كم مدة الضمان؟",
    "هل الإيجار يشمل الكهرباء؟", "كم دفعة علينا؟", "وش نسبة الضريبة؟", "summarise it in arabic",
    "how much do we owe?", "how much is the rent?", "what's the penalty for late payment?", "is there a termination clause?",
    "does it auto-renew?", "what are the payment terms?", "can I cancel the contract early?", "is the contract signed?",
    "what does clause 7 say?", "what does page 2 say?", "translate this contract to arabic", "explain this contract to me in simple words",
    "give me the key points", "list all the dates in this file", "write an email to Sara summarizing this contract", "draft a reply to this letter",
    "is this contract fair?", "what are the risks in this agreement?", "what do I need to know before signing this?", "what's in this pdf?",
    "read this to me", "how many vacation days do I get?", "what is the total on this invoice?", "is VAT included?",
    "when is the payment due?", "what is the landlord's name?", "tell me about this document", "does the contract mention a notice period?",
    "what happens if we pay late?", "turn this into bullet points", "what company is this contract with?", "how long is the warranty?",
    "لخص لي هذا الملف", "مين وقع على العقد؟", "هل العقد يتجدد تلقائياً؟", "كم الغرامة إذا تأخرنا؟",
    "وش شروط الدفع؟", "مين الأطراف؟", "ترجم العقد للإنجليزي", "اشرح لي العقد بشكل بسيط",
    "عطني أهم النقاط", "طلع لي التواريخ من الملف", "اكتب إيميل لسارة فيه ملخص العقد", "وش المطلوب مني في هذا الخطاب؟",
    "هل فيه شرط جزائي؟", "كم يوم إجازة لي حسب العقد؟", "وش رأيك في العقد؟", "اقرأ لي الملف",
    "وش مكتوب في الصفحة الثانية؟", "كم الضريبة في الفاتورة؟", "متى موعد الدفع؟", "هل العقد في صالحي؟",
    "وش اسم المورد؟", "هل الفاتورة مدفوعة؟", "ابي ملخص", "وش يتكلم عنه؟",
    "قارن بين العقدين",
  ])('asks of a part of it: %s', (words) => {
    expect(asksWhatItSays(words, CONTRACT)).toBe(true);
  });

  it.each([
    "what is the weather today?", "how long is the flight to London?", "how much is a Tesla?", "what is the average rent in Riyadh?",
    "what is a security deposit?", "how many vacation days are normal in Saudi?", "who won the world cup?", "when is the next holiday?",
    "what is the capital of France?", "is there a pharmacy near me?", "can I eat eggs every day?", "what happens if I drink too much coffee?",
    "how do I negotiate the rent?", "what are good team names?", "does it rain in Abha?", "who is the CEO of Apple?",
    "what is the best way to save money?", "how many people live in Jeddah?", "what is the meaning of liability?", "should I learn Python?",
    "what is the tallest building?", "when should I plant tomatoes?", "is there life on Mars?", "what are the five pillars of Islam?",
    "how much water should I drink?", "what does a lawyer do?", "how long does a visa take?", "what is inflation?",
    "who invented the phone?", "what's the time in Tokyo?", "write a poem", "what can I cook with chicken?",
    "what is the exchange rate?", "how much does an iPhone cost?", "explain the rules of chess", "what is the minimum wage in Saudi Arabia?",
    "what is a fair notice period?", "كم سعر الآيفون؟", "وش أفضل مطعم في الرياض؟", "كم يوم في السنة؟",
    "متى صلاة المغرب؟", "مين مدرب الهلال؟", "وش يعني ضمان؟", "كيف أتفاوض على الإيجار؟",
    "كم متوسط الإيجار في الرياض؟", "وش الطقس اليوم؟", "هل فيه حياة في المريخ؟", "كم عمر الأرض؟",
    "متى العطلة؟", "ما هي عاصمة فرنسا؟", "وش أسوي إذا زعلت زوجتي؟", "كم لازم أشرب ماء؟",
    "متى تفتح البنوك؟", "هل القهوة مضرة؟", "من هو مخترع الهاتف؟", "كم ضريبة القيمة المضافة في السعودية؟",
    "وش الأخبار؟", "make this smaller than 5 MB", "convert this to word", "add a password to this contract",
    "where is this file?", "how do I sign this pdf?", "can I add a signature to this contract?", "send this file to Sara",
    "rotate the pages of this pdf", "what is the weather like in Riyadh in winter?", "who is the president of France?", "what time is it?",
    "how much is 250 dollars in riyals?", "what is the capital of Japan?", "write an email to Ahmed asking him to send the contract", "write an email to Sara that I am attaching the contract",
    "remind me to sign the contract tomorrow", "write a letter of resignation", "draft a rental contract for an apartment", "translate \"the contract is ready to be signed by both parties\" to arabic",
    "how do I remove the password from this pdf?", "why can't I edit this pdf?", "is it safe to open this file?", "make the app dark",
    "what are the laws for rental contracts in Saudi?", "how long does it take to learn Arabic?", "how many days in February 2028?", "extract page 2 from this file",
    "split this contract into pages", "print this document", "rename this file to final", "what is VAT?",
    "give me 5 tips for a job interview", "how do I make a summary in word?", "what should I say to a late client?", "what is your name?",
    "is it going to rain?", "which tool makes a pdf smaller?", "كيف أكتب عقد؟", "وش يعني عقد؟",
    "حول هذا الملف وورد", "حط كلمة سر على العقد", "وين الملف؟", "افتح الملف",
    "اكتب إيميل لأحمد يرسل العقد", "ذكرني أوقع العقد بكرة", "كيف الجو في الرياض؟", "متى رمضان؟",
    "اكتب لي عقد إيجار", "احذف الصفحة الثالثة", "كم سعر الدولار؟", "وش تقدر تسوي بالملف؟",
    "اطبع العقد", "وش اسمك؟", "اكتب خطاب استقالة", "كيف أطلب إجازة؟",
    "ادمج الملفين", "وش أفضل طريقة أتعلم إنجليزي؟", "كم يوم في فبراير؟", "خل الخط كبير",
    "وش هي ضريبة القيمة المضافة؟", "قل لي نكتة",
  ])('asks the world, or for something else: %s', (words) => {
    expect(asksWhatItSays(words, CONTRACT)).toBe(false);
  });

  it('takes no time over long words with no end', () => {
    const began = performance.now();
    for (const word of ['is there a ', 'what the rent ', 'هل فيه شرط ', 'كم الايجار في ', 'summarize the the ', 'a '])
      asksWhatItSays(word.repeat(300 / word.length).slice(0, 299), CONTRACT);
    expect(performance.now() - began).toBeLessThan(500);
  });

  it('knows a file by its name', () => {
    expect(asksWhatItSays('when does Al Noor lease end?', ['Al Noor lease.pdf'])).toBe(true);
    expect(asksWhatItSays('what does the Budget 2026 file say about travel?', ['Budget 2026.xlsx'])).toBe(true);
    expect(asksWhatItSays('متى ينتهي عقد النور؟', ['عقد النور.pdf'])).toBe(true);
    expect(asksWhatItSays('when does the other lease end?', ['Al Noor lease.pdf'], false)).toBe(false);
  });

  it('is not asked when no file is chosen', () => {
    expect(asksWhatItSays('what is this contract about?', [])).toBe(false);
  });

  it('leaves "it" to the answer before, and not a file that is named', () => {
    expect(asksWhatItSays('when does it end?', CONTRACT, false)).toBe(false);
    expect(asksWhatItSays('when does this contract end?', CONTRACT, false)).toBe(true);
  });
});

describe('the paper open in front, asked about in other words (K62)', () => {
  it.each([
    'is a deposit required?',
    'how much notice do I need to give?',
    'do I have to give notice before leaving?',
    'are pets allowed?',
    'which court handles disputes?',
    'what currency is it in?',
    'can they raise the rent?',
    'how much tax did they add?',
    "what's the account number?",
    'did they give us a discount?',
    'what items are on it?',
    'is there anything about confidentiality?',
    'give me a one line summary',
    'هل لازم أعطيهم إشعار قبل ما أطلع؟',
    'هل فيه فترة تجربة؟',
    'هل الأسعار شاملة الضريبة؟',
    'وش رقم الحساب؟',
    'وش البنود المهمة؟',
    'هل يغطي الأسنان؟',
    'وش نطاق العمل؟',
    'هل يحق لهم يرفعون الإيجار؟',
  ])('%s is asked of the paper', (words) => {
    expect(asksOfAPaper(words)).toBe(true);
  });
  it.each([
    'how long is the warranty on a Toyota?',
    'how many vacation days do Saudi employees get?',
    'is a visa required for Turkey?',
    'are dogs allowed on planes?',
    'which party won the election?',
    'which city is the largest in the world?',
    'will they increase fuel prices?',
    'did they win the match?',
    'is there anything about football today?',
    'how do I write a notice?',
    'كم مدة الضمان على آيفون؟',
    'متى تبدأ الدراسة؟',
    'هل لازم فيزا لتركيا؟',
    'هل ممنوع التصوير في المطار؟',
    'هل لازم أشرب ماء كثير؟',
    'وش رقم الإسعاف؟',
  ])('%s is not', (words) => {
    expect(asksOfAPaper(words)).toBe(false);
  });
  it.each(['what is a contract?', 'what is the capital of France?', 'who wrote Hamlet?', 'how do I boil an egg?', 'how do I write a contract?', 'how can I learn to drive?', 'كيف أطبخ الرز؟', 'وش عاصمة فرنسا؟', 'كيف أكتب عقد؟'])('%s is plainly of the world', (words) => {
    expect(asksOfTheWorld(words)).toBe(true);
  });
  it.each(['how do I cancel?', 'how can I terminate early?', 'how do I renew it?', 'how do I claim?', 'كيف أجدد العقد؟', 'كيف ألغي الاشتراك؟', 'who keeps the deposit?', 'is parking free?', 'what percentage do I keep?', 'هل يسمحون بالحيوانات؟'])('%s may be of what is in front', (words) => {
    expect(asksOfTheWorld(words)).toBe(false);
  });
});
