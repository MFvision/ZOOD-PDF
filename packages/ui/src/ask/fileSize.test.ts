import { describe, expect, it } from 'vitest';
import { aboutSize, sizeAnswer, sizeAsked, withSizes } from './fileSize';

const MB = 1024 * 1024;

describe('a question about the size of a file', () => {
  it.each([
    ['is this pdf under 5 MB?', 'under', 5 * MB],
    ['Is the file less than 2.5MB', 'under', 2.5 * MB],
    ['is the size of this file below 500 kb?', 'under', 500 * 1024],
    ['is it over ten megabytes?', 'over', 10 * MB],
    ['tell me if this document is bigger than 1 GB', 'over', 1024 * MB],
    ['this file is under 5 MB?', 'under', 5 * MB],
    ['are these files under 20 MB in size?', 'under', 20 * MB],
    ['هل حجم الملف أقل من ٥ ميجا؟', 'under', 5 * MB],
    ['هل هذا الملف أكبر من ١٠ ميقا', 'over', 10 * MB],
    ['حجم الملف أقل من ٥ ميجا؟', 'under', 5 * MB],
    ['الملف تحت خمسة ميجا ولا لا', 'under', 5 * MB],
    ['هل الملف ما يتعدى ٢٫٥ ميجابايت؟', 'atMost', 2.5 * MB],
    ['قل لي اذا الملف فوق ٣٠٠ كيلو', 'over', 300 * 1024],
  ])('%s', (words, way, bytes) => {
    expect(sizeAsked(words)?.limit).toEqual({ way, bytes });
  });

  // The checker's (2027-01-01), which the lighter model got wrong with the size in front of it, and more of the kind.
  it.each([
    ['does the contract exceed 5 MB?', 5], ['does this file go over 10 MB?', 10], ['will this fit in 20 MB?', 20], ['is the contract under 2 MB?', 2],
    ['the upload limit is 5 MB, is this ok?', 5], ['can I upload this if the limit is 10 MB?', 10], ['is my report less than 3 megabytes', 3],
    ['هل حجم العقد اقل من ٢ ميجا؟', 2], ['هل يتعدى الملف ٢٠ ميجابايت؟', 20], ['هل يزيد الملف عن ٥ ميجا؟', 5], ['هل العقد أكبر من ١٠ ميجا؟', 10], ['هل الملف يطلع أقل من ٨ ميجا؟', 8],
    ['حد الرفع ٥ ميجا، هل الملف مناسب؟', 5], ['ينفع أرسله بالإيميل والحد ٢٥ ميجا؟', 25],
    ['الملف هذا يدخل في حدود ١٠ ميجا؟', 10], ['الحد الأقصى ٥MB هل أتجاوزه؟', 5], ['is this 5 MB?', 5], ['can it be uploaded if the max is 5 MB?', 5], ['could this be over 5 MB?', 5], ['هل حجم الملف ٥ ميجا؟', 5], ['can you tell me if the contract fits in 5MB?', 5], ['تقدر تقول لي إذا العقد فوق ٥ ميجا؟', 5],
  ])('beside a size: %s', (words, size) => {
    expect(sizeAsked(words)?.limit).toEqual({ way: 'beside', bytes: size * MB });
  });
  it.each(['الملف يتجاوز ٢٥ ميجا؟'])('over: %s', (words) => {
    expect(sizeAsked(words)?.limit).toEqual({ way: 'over', bytes: 25 * MB });
  });
  it.each(['is it small enough to email?', 'is this file too big to email?', 'is the contract too large to send by email', 'الملف كبير على الإيميل؟', 'هل الملف مناسب للإيميل؟'])('by email: %s', (words) => {
    expect(sizeAsked(words)?.limit).toEqual({ way: 'email', bytes: null });
  });

  it.each(['whats the file size', 'أبي أعرف حجم الملف', 'كم حجمه؟', 'how big is this file?', "what's the size of this pdf", "what is the file's size?", 'what size is my document', 'how many MB is this file', 'tell me how big the file is', 'كم حجم الملف؟', 'وش حجم هذا الملف', 'ما هو حجم الملف', 'الملف كم ميجا؟', 'كم ميجا الملف', 'الملف كم حجمه'])('%s', (words) => {
    expect(sizeAsked(words)).toMatchObject({ limit: null });
  });

  it.each([
    'can you get this pdf under 5 MB',
    'خل الملف تحت ١٠ ميجا',
    'ابي الملف أقل من ٥ ميجا',
    'الملف أقل من ٥ ميجا',
    'find my files bigger than 50 MB',
    'how big is the file limit in Gmail?',
    'what is the largest file I can email?',
    'is this model under 5 GB of memory?',
    'is this file ready?',
    'كم صفحة في الملف؟',
    'كبر حجم الخط',
    'is this house over 5 million?',
    'can this be made smaller than 5 MB?',
    'can you get it below 5 MB?',
    'ممكن تصغر الملف الى ٥ ميجا؟',
    'how do I get this file under 5 MB?',
    'does Gmail take 25 MB?',
    // To be done, and only named beside a size (the checker's second list, 2027-01-01).
    'هل تقدر تخلي الملف أقل من ٥ ميجا؟',
    'can you email this 5 MB file to Sara?',
    'هل ممكن ترسل الملف اللي حجمه ٥ ميجا لسارة؟',
    'can this be 5 MB instead?',
    'can I have this at 2 MB',
    'can this be under 5 MB?',
    'is there a way to have this file under 5 MB?',
    'could you please have it below 3 MB?',
    'send this to Sara if it is under 5 MB',
    "print it if it's below 10 MB",
    'will you check if the file is over 5 MB and then sign it?',
    'أرسل الملف لسارة إذا كان أقل من ٥ ميجا',
    'هل السياسة تمنع المرفقات فوق ١٠ ميجا؟',
    'does this invoice bill us for 500 MB?',
    'does the policy allow attachments over 10 MB?',
    // What is written in the file, not how big it is.
    'does this contract mention a 5 MB limit?',
    'is the 20 MB limit in the contract per file?',
    'is this laptop with 16 GB good?',
    'هل ينص العقد على ٥ ميجا لكل ملف؟',
    'هل العقد يشمل ١٠ جيجا انترنت؟',
    'send this file to Ahmed by email',
    'is it over 5 MB or under 10 MB?',
  ])('not one: %s', (words) => {
    expect(sizeAsked(words)).toBeNull();
  });

  it('a chosen file by its name', () => {
    const names = ['Contract.pdf', 'The Contract.pdf', 'عقد العمل.pdf'];
    expect(sizeAsked('is Contract.pdf under 5 MB?', names)?.only).toBe('Contract.pdf');
    expect(sizeAsked('كم حجم عقد العمل.pdf؟', names)?.only).toBe('عقد العمل.pdf');
    // Another than those chosen: said so, never answered with the size of a file that was not asked about.
    expect(sizeAnswer(sizeAsked('is Budget.pdf under 5 MB?', names)!, [{ name: 'Contract.pdf', bytes: MB }], 'en')).toEqual({ say: 'Budget.pdf is not selected, so I have no size to read. Select it, then ask again.', known: false });
  });

  it('"it" may be something else when no file is chosen', () => {
    expect(sizeAsked('is it under 5 MB?')?.loose).toBe(true);
    expect(sizeAsked('is this file under 5 MB?')?.loose).toBe(false);
  });
});

describe('the answer', () => {
  const ask = (words: string) => sizeAsked(words)!;
  const contract = { name: 'Contract.pdf', bytes: Math.round(7.3 * MB) };

  it('is what was measured, with yes or no before it', () => {
    expect(sizeAnswer(ask('is this pdf under 5 MB?'), [contract], 'en')).toEqual({ say: 'No. Contract.pdf is 7.3 MB.', known: true });
    expect(sizeAnswer(ask('is this pdf over 5 MB?'), [contract], 'en').say).toBe('Yes. Contract.pdf is 7.3 MB.');
    expect(sizeAnswer(ask('how big is this pdf?'), [contract], 'en').say).toBe('Contract.pdf is 7.3 MB.');
    expect(sizeAnswer(ask('هل حجم الملف أقل من ٥ ميجا؟'), [contract], 'ar').say).toBe('لا. حجم Contract.pdf هو 7.3 MB.');
  });

  it('beside a size it says how the two stand, with no yes or no to get wrong', () => {
    expect(sizeAnswer(ask('does the contract exceed 5 MB?'), [contract], 'en').say).toBe('Contract.pdf is 7.3 MB. That is more than 5 MB.');
    expect(sizeAnswer(ask('will this fit in 20 MB?'), [contract], 'en').say).toBe('Contract.pdf is 7.3 MB. That is less than 20 MB.');
    expect(sizeAnswer(ask('هل حجم العقد اقل من ٢ ميجا؟'), [contract], 'ar').say).toBe('حجم Contract.pdf هو 7.3 MB. وهذا أكثر من 2 MB.');
    expect(sizeAnswer(ask('will these fit in 5 MB?'), [contract, { name: 'b.pdf', bytes: MB }], 'en').say).toBe('The 2 files are 8.3 MB together; the largest is Contract.pdf, 7.3 MB. 1 of the 2 are more than 5 MB.');
    expect(sizeAnswer(ask('is it small enough to email?'), [contract], 'en').say).toMatch(/^Contract\.pdf is 7\.3 MB\. Many email services/);
  });

  it('close to the size it is held to, it says by how much', () => {
    expect(sizeAnswer(ask('is this pdf under 5 MB?'), [{ name: 'a.pdf', bytes: 5 * MB + 20_000 }], 'en').say).toBe('No. a.pdf is 5.02 MB.');
    expect(sizeAnswer(ask('is this pdf under 5 MB?'), [{ name: 'a.pdf', bytes: 5 * MB - 1 }], 'en').say).toBe('Yes. a.pdf is 5,242,879 B.');
  });

  it('of several files: how many fit, all together, and the largest', () => {
    const files = [contract, { name: 'b.pdf', bytes: MB }, { name: 'c.pdf', bytes: MB }];
    expect(sizeAnswer(ask('are these files under 5 MB?'), files, 'en').say).toBe('2 of the 3 files are. The 3 files are 9.3 MB together; the largest is Contract.pdf, 7.3 MB.');
    expect(sizeAnswer(ask('are these files under 10 MB?'), files, 'en').say).toMatch(/^Yes\. The 3 files/);
    expect(sizeAnswer(ask('are these files under 500 kb?'), files, 'en').say).toMatch(/^No\. The 3 files/);
  });

  it('never makes one up: no file chosen, or one that cannot be read', () => {
    expect(sizeAnswer(ask('is this pdf under 5 MB?'), [], 'en')).toMatchObject({ known: false });
    expect(sizeAnswer(ask('is this pdf under 5 MB?'), [{ name: 'gone.pdf', bytes: null }], 'en')).toEqual({ say: 'I could not read the size of gone.pdf.', known: false });
  });
});

it('a model asked in other words is told the sizes', () => {
  expect(aboutSize('is this file too big to email?')).toBe(true);
  expect(aboutSize('الملف كبير على الإيميل؟')).toBe(true);
  expect(aboutSize('who signed this?')).toBe(false);
  expect(withSizes([{ name: 'a.pdf', bytes: 3 * MB }, { name: 'b.pdf', bytes: null }])).toEqual(['a.pdf (3.0 MB)', 'b.pdf (size not known)']);
  expect(withSizes([{ name: 'a.pdf', bytes: 7 * MB }], 'is it over 5 MB or under 10 MB?')).toEqual(['a.pdf (7.0 MB, more than 5 MB, less than 10 MB)']);
});
