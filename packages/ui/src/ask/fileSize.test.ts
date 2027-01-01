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

  it.each(['how big is this file?', "what's the size of this pdf", "what is the file's size?", 'what size is my document', 'how many MB is this file', 'tell me how big the file is', 'كم حجم الملف؟', 'وش حجم هذا الملف', 'ما هو حجم الملف', 'الملف كم ميجا؟', 'كم ميجا الملف', 'الملف كم حجمه'])('%s', (words) => {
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
  ])('not one: %s', (words) => {
    expect(sizeAsked(words)).toBeNull();
  });

  it('a chosen file by its name', () => {
    const names = ['Contract.pdf', 'The Contract.pdf', 'عقد العمل.pdf'];
    expect(sizeAsked('is Contract.pdf under 5 MB?', names)?.only).toBe('Contract.pdf');
    expect(sizeAsked('كم حجم عقد العمل.pdf؟', names)?.only).toBe('عقد العمل.pdf');
    expect(sizeAsked('is Budget.pdf under 5 MB?', names)).toBeNull();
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
});
