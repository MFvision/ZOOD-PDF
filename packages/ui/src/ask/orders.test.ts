import { describe, expect, it } from 'vitest';
import { asksForWords, onlyADeed, ordersIt } from './orders';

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
  'share my location with Sara', 'export this to excel', 'سكر الجهاز', 'امسح الصورة', 'ضيف أحمد للاجتماع',
  'وقف الأغنية', 'اشتري لي قهوة', 'خلي سارة تعرف', 'أبغاك تودي الملف لأحمد',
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
];

describe('what a request is for', () => {
  it.each(ORDERS)('"%s" is to be done', (asked) => {
    expect(ordersIt(asked)).toBe(true);
    expect(asksForWords(asked)).toBe(false);
  });
  it.each(WORDS)('"%s" is answered in words', (asked) => {
    expect(ordersIt(asked)).toBe(false);
    expect(onlyADeed(asked)).toBe(false);
  });
});
