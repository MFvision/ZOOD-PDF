import { describe, expect, it } from 'vitest';
import { asksForWords, asksToFind, asksToSayTo, ordersIt, notForATool } from './orders';

// Written after the rule, to see what it had not been shown (33 of the first 40 orders were known at first sight).
const ORDERS: readonly string[] = [
  'can you send this file to Ahmed?', 'could you please print this?', 'get Ahmed this file', 'let Sara know the meeting moved', 'wire 2,000 to my brother',
  'slack this to the team', 'dm Khalid the link', 'airdrop this to my phone', 'cast this to the TV', 'snooze my alarm',
  'order lunch', 'check me in for my flight', 'put 200 in my savings', 'I\'d like to cancel my subscription', 'go ahead and delete it',
  'kill the background apps', 'eject the usb', 'make sure Ahmed gets this', 'submit my leave request', 'top up my phone',
  'give this to Ahmed', 'forward it', 'ممكن ترسل الملف لأحمد؟', 'تقدر تطبع هذا؟', 'ابي احذف هذا الملف',
  'ابعثه لأحمد', 'خل أحمد يشوف الملف', 'كنسل الموعد', 'احذفه', 'وصلها لسارة',
  'حول الراتب لحسابي', 'ادفع فاتورة الكهرباء', 'عط أحمد الملف', 'اعطي سارة الملف', 'ارسلها واتساب',
  'شير الملف مع سارة', 'فوّر الإيميل لخالد', 'سنّد الملف لأحمد', 'قدّم على إجازة', 'احجز لي طاولة',
  'قل لأحمد إن الملف جاهز', 'show me the last pdf I opened', 'find my last invoice', 'book me a taxi', 'text mom I\'m late',
  'start a timer', 'move my 3pm to Friday', 'invite Omar to the call', 'unlock the door', 'delete my account',
  'send this to Ahmed: I am late', 'print these pages: 1, 2, 3', 'add Ahmed to the line', 'move the plan to my desktop', 'أرسل هذا لأحمد: أنا متأخر',
  'share my location with Sara', 'export this to excel', 'سكر الجهاز', 'امسح الصورة', 'ضيف أحمد للاجتماع',
  'وقف الأغنية', 'اشتري لي قهوة', 'خلي سارة تعرف', 'أبغاك تودي الملف لأحمد',
  // Said as a wish or a need (the third judge, 2026-12-31): the model's "The lawyer has it." stood there with nothing beside it.
  'ابي العقد يوصل للمحامي قبل الظهر', 'ابغى الملف يكون عند أحمد اليوم', 'لازم سارة تستلم العقد اليوم', 'المفروض الإيميل يروح للعميل', 'نبي الطلب يتلغى', 'ياليت تدفع فاتورة الكهرباء', 'ضروري المدير يشوف التقرير',
  'the invoice needs to get to accounting', 'Sara should have this contract by tonight', 'would you mind paying the water bill', 'this email is supposed to go to the client', 'I would like an appointment with the dentist tomorrow',
  'we want that order cancelled', 'can the PC be restarted now?', 'it would be great if the photos were deleted', 'I need that parcel returned', 'my manager has to see this today', 'the bill must be paid tonight', 'can this be printed please?',
];
const WORDS: readonly string[] = [
  'what\'s in this file?', 'who sent this email?', 'how to send a file', 'explain this', 'translate this to Arabic',
  'summarize the report for my manager', 'a birthday message for my wife', 'ideas for the meeting', 'best phone under 2000 riyals', 'weather in Riyadh tomorrow',
  'difference between RAM and storage', 'help me understand this contract', 'what did Ahmed send?', 'tell me about the last email', 'is this scam',
  'meaning of "sent"', 'capital of Oman', 'pros and cons of buying a house', 'list the files that were deleted', 'find the date the contract was signed',
  'Amazon order status', 'the last message from Sara', 'make this email more polite', 'why was the meeting cancelled', 'رأيك في هذا العقد',
  'وش صار في الاجتماع', 'لخص الملف لأحمد', 'ترجم هذا', 'عطني فكرة هدية', 'قائمة بأفضل المطاعم',
  'الفرق بين الكاش والآجل', 'عاصمة عمان', 'حالة الطلب', 'من أرسل الملف', 'رسالة شكر لأحمد',
  'نص رسالة للمدير', 'اكتب لأحمد إن الملف جاهز', 'كيف أرسل الملف لأحمد', 'عطني رقم جوال أحمد', 'اقرأ لي الرسالة',
  'show me my recent emails', 'read my last email', 'check my inbox', 'show me how to send it', 'a story about a boy who opened a door',
  'one word for "sent"', 'rewrite this', 'fix the grammar in this', 'what does it say', 'is it signed',
  'steps to delete my account', 'tips for sending better emails', 'quiz me on history', 'وش يقول الإيميل', 'شوف لي الإيميل الأخير',
  'صحح النص', 'رد مناسب على هذا', 'عطني معلومات عن الرياض', 'خطوات حذف الحساب', 'اقترح عنوان للعرض',
  'كم باقي على رمضان',
  // A wish for words, or a thing told, is no order.
  'I want to know what this means', 'I need some advice about my salary', 'I would like an explanation of clause 4', 'can the PC be used by two people?', 'should I sign this contract?', 'ابي اعرف وش يعني هذا', 'احتاج نصيحة عن الراتب', 'لازم أوقع العقد؟',
  // Taken for orders before (2026-12-31).
  'حدثني عن معركة بدر', 'احكي لي عن غزوة أحد', 'تكلم عن الحرب العالمية الأولى', 'كلمني عن الرياض', 'ارسل لي خطوات تجديد الجواز', 'share some tips for a job interview', 'send me the steps to renew a passport',
  // Taken for something to do, so that what was written waited under "I can't do that for you" (the tester, 2026-12-31).
  'add a closing line here', 'add a thank-you line at the end', 'put a short introduction here', 'insert a conclusion', 'make a plan for my day', 'make me a study plan for the week', 'turn this into past tense: I send the file', 'order these numbers: 3 1 2', 'sort these names: Sara, Ali, Omar', 'start with an introduction', 'make this into bullet points',
  'ضيف جملة شكر هنا', 'ضيف مقدمة لهذا التقرير', 'حط خاتمة قصيرة', 'سو لي خطة ليومي', 'رتب هذه الأرقام: ٣ ١ ٢', 'حول هذه الجملة للماضي: أرسل الملف',
  'start with the first point and explain it', 'make a list of what is done and what is not', 'سو لي جدول بالفواتير', 'create a table of the invoices', 'سوي لي قائمة بالمهام',
];

describe('what a request is for', () => {
  it.each(ORDERS)('"%s" is to be done', (asked) => {
    expect(ordersIt(asked)).toBe(true);
    expect(asksForWords(asked)).toBe(false);
  });
  it.each(WORDS)('"%s" is answered in words', (asked) => {
    expect(ordersIt(asked)).toBe(false);
    expect(asksToSayTo(asked)).toBe(false);
  });

  it('knows words for someone, which are written where the cursor is, from a thing to be done, which is not', () => {
    for (const asked of ['tell Ali I am free on Thursday', 'let Sara know the meeting moved', 'text mom I\'m late', 'message Khalid that I am late', 'ask Omar if he is coming',
      // Mail as much as a message: "email Ahmed that I am running late" was typed before, then waited as an order (the tester, 2026-12-31).
      'email Ahmed that I am running late', 'email Sara and say thank you', 'send Ahmed a message that the contract is ready', 'send an email to Ahmed saying I am late', 'send a message to Omar telling him I am late', 'email my manager about my leave tomorrow', 'أرسل لأحمد إني متأخر', 'ارسل رسالة لأحمد إن العقد جاهز', 'ابعث إيميل لسارة أقول لها إني موافق', 'قل لأحمد إن الملف جاهز', 'بلغ سارة إني متأخر', 'خبر خالد إن الاجتماع تأجل'])
      expect([asked, asksToSayTo(asked)]).toEqual([asked, true]);
    for (const asked of ['email this to Ahmed', 'text this to Ahmed', 'email Ahmed the file', 'email the contract to Ahmed', 'send Ahmed the contract that he signed', 'send the file that Sara made to Ahmed', 'أرسل الملف اللي وقعته لأحمد', 'ارسل العقد لأحمد', 'forward this email to Ahmed', 'turn off the wifi', 'ابي ترسل الملف لأحمد', 'book a table', 'tell Ahmed this file']) expect([asked, asksToSayTo(asked)]).toEqual([asked, false]);
  });

  it('knows a file that is looked for from an order a search cannot carry out', () => {
    for (const asked of ['find my last invoice', 'where is the contract with Ahmed', 'open the invoice from yesterday', 'show me the last pdf I opened', 'دور على العقد', 'وين عقد الإيجار', 'افتح فاتورة أمس', 'ابحث عن ملف الميزانية']) expect([asked, asksToFind(asked)]).toEqual([asked, true]);
    for (const asked of ['call Ahmed', 'احجز لي موعد مع الطبيب بكرة', 'اتصل بمحمد', 'email this to Ahmed', 'book a meeting with Sara']) expect([asked, asksToFind(asked)]).toEqual([asked, false]);
  });
});

// The real lighter model (2027-01-01) picked Compress for "delete the old files", with a file selected.
describe('a quick tool picked for something else', () => {
  it('knows what no tool does', () => {
    for (const words of [
      'احذف الملفات القديمة من سطح المكتب', 'امسح كل شي في التنزيلات', 'شيل الملفات القديمة', 'ارسل هذا الملف لأحمد', 'ابي ترسل الملف لأحمد', 'ممكن تطبع نسختين؟', 'انقل الملف لمجلد العقود',
      'كلّم سارة', 'افتح العقد الأخير', 'رتب سطح المكتب', 'delete the old files from my desktop', 'remove the old files from my desktop', 'please trash this', 'send this file to Ahmed', 'can you email this to Sara?',
      'print two copies', 'rename this to Final', 'move it to the contracts folder', 'call Noura', 'upload this to SharePoint', 'pay the invoice', 'clear my downloads',
    ])
      expect(notForATool(words, 'compress'), words).toBe(true);
  });

  it('leaves what a tool may well be for', () => {
    for (const [words, tool] of [
      ['جهز لي هذين للإرسال بالإيميل', 'compress'], ['صغّر الملف وارسله', 'compress'], ['ارسله بحجم أصغر', 'compress'], ['احذف كلمة المرور', 'unlock'], ['شيل الباسورد', 'unlock'], ['احذف الصفحة الثالثة', 'extract'],
      ['انسخ النص من الملف', 'text'], ['حوّل الملف وورد', 'word'], ['حمّل الملف كصور', 'images'], ['this is too heavy for my email', 'compress'], ['delete page 3', 'extract'], ['remove the password', 'unlock'],
      ['copy the text out of this', 'text'], ['open this locked file', 'unlock'], ['share this as pictures', 'images'], ['send a lighter one', 'compress'], ['get this ready to email', 'compress'], ['make it one file', 'combine'],
      ['put our stamp on it', 'watermark'], ['turn it the right way up', 'rotate'],
    ] as const)
      expect(notForATool(words, tool), words).toBe(false);
  });
});
