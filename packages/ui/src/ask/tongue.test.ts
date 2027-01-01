import { describe, expect, it } from 'vitest';
import { languageAsked, translationAsked, writtenInAnother, wrongLanguage } from './tongue';

describe('the language asked for by name', () => {
  it('is known', () => {
    for (const words of ['translate to Arabic: the meeting moved to Monday', 'translate this into Arabic', 'can you translate this to Arabic?', 'write an apology in Arabic', 'reply in formal Arabic', 'how do you say good luck in Arabic?', 'translate "good luck" to Arabic', 'ترجم للعربي: the meeting moved', 'ترجم هذا إلى العربية', 'اكتب لي رسالة باللغة العربية', 'رد عليه بالعربي'])
      expect(languageAsked(words), words).toBe('ar');
    for (const words of ['translate to English: تأجل الاجتماع', 'ترجم للإنجليزي: تأجل الاجتماع', 'ترجمها بالانقليزي', 'اكتب إيميل بالإنجليزية للمدير', 'write it in simple English', 'حول النص للغة الإنجليزية', 'ترجم من العربي للانجليزي'])
      expect(languageAsked(words), words).toBe('en');
  });
  it('is none where no language is asked for', () => {
    for (const words of ['can you translate to Arabic?', 'translate this to French', 'who speaks Arabic here', 'write to the Arabic teacher', 'summarize the Arabic contract', 'explain it in an English letter', 'وش أصعب شي في العربي', 'هل تترجم للعربي؟', 'translate: I study in English', 'hello'])
      expect(languageAsked(words), words).toBeNull();
  });
});

describe('an answer in the wrong language', () => {
  it('is known when a language was asked for, in a few words too', () => {
    expect(wrongLanguage('The meeting moved to Monday.', 'translate to Arabic: the meeting moved to Monday', 'en')).toBe('ar');
    expect(wrongLanguage('Good luck', 'how do you say good luck in Arabic?', 'en')).toBe('ar');
    expect(wrongLanguage('تأجل الاجتماع إلى يوم الاثنين.', 'ترجم للإنجليزي: تأجل الاجتماع إلى يوم الاثنين', 'ar')).toBe('en');
  });
  it('is right in it, with a word of the other, and where no language can be told', () => {
    expect(wrongLanguage('نُقل الاجتماع إلى يوم الاثنين.', 'translate to Arabic: the meeting moved to Monday', 'en')).toBeNull();
    expect(wrongLanguage('"Good luck" is «بالتوفيق».', 'how do you say good luck in Arabic?', 'en')).toBeNull();
    expect(wrongLanguage('نُقل اجتماع SAP إلى Teams.', 'translate to Arabic: the SAP meeting moved to Teams', 'en')).toBeNull();
    expect(wrongLanguage('La réunion est déplacée à lundi.', 'ترجم للفرنسي: تأجل الاجتماع', 'ar')).toBeNull();
    expect(wrongLanguage('ترجمة "شكراً جزيلاً" إلى الإنجليزية هي: "Thank you very much".', 'ترجم "شكراً جزيلاً" إلى الإنجليزي', 'ar')).toBeNull();
    expect(wrongLanguage('187', 'translate to Arabic: 187', 'en')).toBeNull();
    expect(wrongLanguage('Ctrl+Shift+S', 'وش اختصار الحفظ باسم', 'ar')).toBeNull();
  });
});

describe('a text written in another language than it was asked for in', () => {
  const english = 'Dear [Name],\n\nI am writing to apologize for the delay.';
  const inbox = 'Dear Mohammed, can you send the contract by Thursday? Regards, Sara';
  it('is known, also beside a window in that language', () => {
    expect(writtenInAnother(english, 'اكتب رسالة اعتذار قصيرة عن التأخير', 'ar', '')).toBe('ar');
    expect(writtenInAnother(english, 'اكتب رسالة اعتذار قصيرة عن التأخير', 'ar', inbox)).toBe('ar');
    expect(writtenInAnother('Thank you all so much!', 'اكتب جملة شكر للفريق', 'ar', '')).toBe('ar');
    expect(writtenInAnother('أعتذر لكم عن التأخير في الرد.', 'write a short apology for the delay', 'en', '')).toBe('en');
    expect(writtenInAnother(english, 'اكتب ايميل اعتذار بالعربي', 'ar', '')).toBe('ar');
  });
  it('is right where the window, the person or the request has that language', () => {
    expect(writtenInAnother('I agree. The contract comes on Thursday.', 'رد عليها إني موافق', 'ar', inbox)).toBeNull();
    expect(writtenInAnother('Can you send the contract by Thursday?', 'صحح النص', 'ar', inbox)).toBeNull();
    expect(writtenInAnother(english, 'اكتب اعتذار بالإنجليزي', 'ar', '')).toBeNull();
    expect(writtenInAnother('The meeting is at five.', 'اكتب the meeting is at five', 'ar', '')).toBeNull();
    expect(writtenInAnother('أعتذر عن التأخير يا John، وأرسل لك ملف SAP اليوم.', 'اكتب اعتذار', 'ar', '')).toBeNull();
    expect(writtenInAnother('Mohammed', 'اكتب اسمي', 'ar', '')).toBeNull();
  });
});

describe('what is to be translated', () => {
  it('is what stands after the colon or in quotation marks', () => {
    expect(translationAsked('translate to Arabic: the meeting moved to Monday')).toEqual({ into: 'ar', text: 'the meeting moved to Monday' });
    expect(translationAsked('ترجم للإنجليزي: تأجل الاجتماع')).toEqual({ into: 'en', text: 'تأجل الاجتماع' });
    expect(translationAsked('how do you say "good luck" in Arabic?')).toEqual({ into: 'ar', text: 'good luck' });
    expect(translationAsked('translate this to Arabic')).toEqual({ into: 'ar', text: '' });
    expect(translationAsked('write an apology in Arabic')).toBeNull();
    expect(translationAsked('translate to French: hello')).toBeNull();
  });
});
