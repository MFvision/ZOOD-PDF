import { describe, expect, it } from 'vitest';
import { BOOK_WORDS } from './book';
import type { BookEntry } from './book';
import { fuzzyPick } from './fuzzy';
import { habitRefused, refusal, settingRefused } from './negation';
import { TOOLS } from '../tools/tools';

describe('a request that says what not to do', () => {
  it('does nothing when it only says what not to do', () => {
    for (const words of [
      "don't delete page 3",
      'do not delete page 3',
      'Don’t undo',
      'dont save',
      'please don’t close the file',
      'never print',
      "don't turn on dark mode",
      "don't turn off auto save",
      'no dark mode',
      'no undo',
      'not now',
      'no thanks',
      "don't open youtube",
      "I don't want to compress it",
      'zood, do not merge the files',
      'لا تحذف الصفحة',
      'لا تحذف الصفحة ٣',
      'لا تحذِفْ الصفحـــة',
      'لا تتراجع',
      'لا تطبع',
      'لاتحفظ',
      'يا زود لا تسكر الملف',
      'لو سمحت لا تضغط الملف',
      'ما ابي احفظ',
      'ما ابغى أطبعه',
      'بلاش تحفظ',
      'مو لازم تحفظ',
      'لا تشغل الوضع الليلي',
      'لا تفتح يوتيوب',
    ])
      expect(refusal(words), words).toBe('all');
  });

  it('is left to the model when a "don\'t" goes with something to do', () => {
    for (const words of [
      "save, but don't print",
      "rotate page 2 and don't delete it",
      'احفظ ولا تطبع',
      'احفظ بس لا تسكر الملف',
      "don't save, print",
      "delete page 3, no wait, don't",
    ])
      expect(refusal(words), words).toBe('some');
  });

  it('is an ordinary request otherwise', () => {
    for (const words of [
      'delete page 3',
      'احذف الصفحة ٣',
      "don't forget to save",
      'لا تنسى تحفظ الملف',
      'no, open the settings',
      'لا، افتح الاعدادات',
      'not only',
      'notify me',
      'number the pages',
      'نون',
      'لابتوب',
      'ما هو الضغط',
      'لا',
      'no',
      'never mind',
      // Said to be kind, and of nothing to do: "no rush" had an empty card (the third judge, 2027-01-01).
      'no rush',
      'no pressure',
      'no hurry at all',
      'no big deal',
      'no stress',
      'لا تستعجل',
      'لا عجلة',
      "don't you think it's long?",
      'find and replace',
      'بسم الله',
      '',
      '   ',
    ])
      expect(refusal(words), words).toBeNull();
  });

  it('is quick on hostile words', () => {
    for (const words of [' '.repeat(200_000), 'لا '.repeat(50_000), "don't ".repeat(30_000), ',,,'.repeat(50_000), 'a'.repeat(200_000)]) {
      const start = performance.now();
      refusal(words);
      expect(performance.now() - start).toBeLessThan(100);
    }
  });
});

describe('a "don\'t" that turns a setting off', () => {
  const turnedOff = (words: string) => {
    const asked = settingRefused(words);
    return asked ? `${asked.entry.id}=${asked.value}` : null;
  };

  it('is the setting turned off when it names one with no verb', () => {
    expect(turnedOff('لا ترد بالصوت')).toBe('talkBack=never');
    expect(turnedOff('no dark mode')).toBe('theme=light');
    expect(refusal('no autosave')).toBe('all');
    expect(refusal('no printing')).toBe('all');
    expect(turnedOff('ما ابي التوهج')).toBe('glow=off');
  });

  it('is nothing when a verb or another choice is named', () => {
    for (const words of ["don't turn off auto save", "don't turn on dark mode", 'لا تشغل الوضع الليلي', "don't delete page 3", 'لا تحذف الصفحة', 'لا تطبع', "don't use purple", 'لا تحفظ'])
      expect(turnedOff(words), words).toBeNull();
  });
});

describe('the words one by one', () => {
  const entries: BookEntry[] = [
    ...Object.keys(BOOK_WORDS).map((id) => ({ id, label: id, menu: '', enabled: true })),
    ...TOOLS.map((tool) => ({ id: `tool-${tool.id}`, label: tool.id, menu: '', enabled: true })),
  ];

  it('never reads an Arabic «لا» as the one-tap setting turned off', () => {
    for (const words of ['لا تحفظ', 'لا تحذف الصفحة', 'لا تطبع', 'لا تسكر الملف', 'لا تروح للصفحة ٥']) {
      const picked = fuzzyPick(words, entries);
      expect(picked?.kind === 'setting' ? picked.ask.entry.id : null, words).not.toBe('oneTap');
    }
  });
});

describe('told not to do what ZOOD does by itself', () => {
  const habit = (words: string) => {
    const found = habitRefused(words);
    return found ? `${found.ask.entry.id}=${found.ask.value ?? 'shown'}` : null;
  };

  // The tester, 2026-12-31: each was answered "Okay, I won't do that" with nothing changed, so a person believed the microphone was off.
  it.each([
    ['do not listen to my microphone', 'askOn=shown'], ["don't use my microphone", 'askOn=shown'], ["don't listen to me", 'askOn=shown'], ['never listen to my mic', 'askOn=shown'], ['stop listening to my microphone', 'askOn=shown'], ["I don't want you to hear me", 'askOn=shown'], ['please do not record my voice', 'askOn=shown'], ["don't listen to my microphone, I am in a meeting", 'askOn=shown'],
    ['لا تسمع المايك', 'askOn=shown'], ['لا تسمعني', 'askOn=shown'], ['لا تتنصت علي', 'askOn=shown'], ['ما ابيك تسمعني', 'askOn=shown'], ['لا تسجل صوتي', 'askOn=shown'], ['وقف تسمع المايك', 'askOn=shown'], ['لا تستخدم المايكروفون', 'askOn=shown'],
    ["don't look at my screen", 'askScreen=off'], ['stop watching my screen', 'askScreen=off'], ['do not read my screen', 'askScreen=off'], ["don't take pictures of my screen", 'askScreen=off'], ["don't look at my screen because it is private", 'askScreen=off'], ['can you not look at my screen', 'askScreen=off'],
    ['لا تشوف شاشتي', 'askScreen=off'], ['لا تطالع الشاشة', 'askScreen=off'], ['لا تصور شاشتي', 'askScreen=off'], ['بطل تراقب شاشتي', 'askScreen=off'],
    ["don't check for updates", 'checkUpdates=off'], ["don't check for updates on your own", 'checkUpdates=off'], ["don't save my recent files", 'keepRecent=off'], ['لا تحفظ الملفات الأخيرة', 'keepRecent=off'], ['لا تحفظ سجل محادثاتي', 'keepChats=off'], ['do not update automatically', 'checkUpdates=off'], ["don't look for new updates", 'checkUpdates=off'], ['لا تدور تحديثات', 'checkUpdates=off'], ['لا تبحث عن تحديثات', 'checkUpdates=off'], ['لا تحدث نفسك', 'checkUpdates=off'],
    ["don't save my chats", 'keepChats=off'], ["don't keep our conversations", 'keepChats=off'], ['لا تحفظ محادثاتي', 'keepChats=off'], ['لا تخزن المحادثات', 'keepChats=off'], ["don't save my requests", 'askHistory=shown'], ['لا تحفظ طلباتي', 'askHistory=shown'],
    ["don't greet me", 'greeting=off'], ["don't say hello to me", 'greeting=off'], ['لا تسلم علي', 'greeting=off'], ['لا ترحب فيني', 'greeting=off'],
    ["don't read the answers aloud", 'talkBack=never'], ["don't talk to me", 'talkBack=never'], ["don't answer out loud", 'talkBack=never'], ['لا تقرأ الأجوبة', 'talkBack=never'], ['لا تتكلم', 'talkBack=never'],
    ["don't search the internet", 'askWeb=off'], ['do not go online', 'askWeb=off'], ['لا تبحث في النت', 'askWeb=off'],
    ["don't click for me", 'doForMe=off'], ['لا تضغط بدالي', 'doForMe=off'],
    ["don't show the bubble", 'bubble=off'], ["don't show the glow", 'glow=off'], ["don't start at login", 'background=off'], ['لا تظهر الفقاعة', 'bubble=off'],
    // Written after the rule: 28 of 39 at first, and 29 of the 31 below left alone.
    ["don't spy on my screen", 'askScreen=off'], ['لا تتجسس على شاشتي', 'askScreen=off'], ["don't keep listening", 'askOn=shown'], ['stop checking for new versions', 'checkUpdates=off'], ["don't nag me about updates", 'checkUpdates=off'], ['لا تزعجني بالتحديثات', 'checkUpdates=off'], ["don't remember what we talk about", 'keepChats=off'], ['لا تقول صباح الخير', 'greeting=off'], ['لا تقول لي صباح الخير', 'greeting=off'], ['لا تسألني إذا بطلع', 'quitAsks=off'], ['do not autosave', 'autosave=off'], ['لا تحفظ تلقائي', 'autosave=off'],
    ["don't keep old versions of my files", 'versions=shown'], ['لا تحفظ النسخ القديمة', 'versions=shown'],
    ["don't ask me before I quit", 'quitAsks=off'], ["don't reopen my last files", 'startWith=home'],
  ])('"%s" is %s', (words, wanted) => {
    expect(habit(words)).toBe(wanted);
  });

  it('is nothing for one thing not to be done, and for other people\'s and programs\' things', () => {
    for (const words of [
      "don't delete page 3", "don't save", "don't save the file", "don't turn on dark mode", "don't turn off auto save", "don't use purple", "don't print the screen", "don't send this to the team", "don't check my email for updates", "don't check for windows updates",
      "don't forget to check for updates", "don't stop", "don't tell Sara", "don't open youtube", "don't let Teams use my microphone", "don't look at the last page", "don't read this page", "don't close the window", 'write "do not listen to me" on the page', "don't listen to Ahmed, delete page 2",
      'لا تحذف الصفحة', 'لا تحفظ', 'لا تحفظ الملف', 'لا تطبع', 'لا تشغل الوضع الليلي', 'لا تكلم أحمد', 'لا تسمع كلام أحمد', 'لا تنسى تدور تحديثات', 'لا تقرأ هذه الصفحة', 'لا تفتح يوتيوب', 'لا تسلم الملف لأحمد',
      "don't use the screen sharing", "don't use the net amount", "don't check the box on page 2", "don't say anything about the price in the letter", "don't update the total", 'لا تسجل الدخول', 'لا تدور في الصفحة ٣', 'لا تحدث الجدول', 'لا تصور الصفحة',
    ])
      expect([words, habit(words)]).toEqual([words, null]);
  });

  it('is quick on hostile words', () => {
    for (const words of ['لا '.repeat(50_000), "don't listen ".repeat(30_000), `don't save ${'a '.repeat(100_000)}`]) {
      const start = performance.now();
      habitRefused(words);
      expect(performance.now() - start).toBeLessThan(200);
    }
  });
});
