import { describe, expect, it } from 'vitest';
import { choosePages } from '../batch/pages';
import type { PageChoice } from '../batch/pages';
import { translate } from '../i18n/messages';
import type { Lang, TKey, TParams } from '../i18n/messages';
import { MAX_LIST, cutEvery, pageWork, picksOf, pointedAt, typedList, wholeChoice } from './pageWork';
import type { PageWork } from './pageWork';
import { MAX_SPLIT_PARTS, findQuickTool, splitGroups, windowOptions } from './plan';
import type { SplitOptions } from './plan';
import { choiceWords, counted, doWords } from './words';

/** What the quick window's tools take of the file in view, and the words that say so. */

const list = (text: string) => ({ pages: { which: 'list', list: text } });
const whole = (which: PageChoice['which']) => ({ pages: { which, list: '' } });
const pagesOf = (options: unknown, count: number) => choosePages((options as { pages: PageChoice }).pages, count);
const extract = (options: unknown, count: number, several = false) => pageWork('pages', options, count, several)!;
const split = (options: Partial<SplitOptions>, count: number, several = false) => pageWork('cuts', { how: 'ranges', every: 1, ranges: '', ...options }, count, several)!;
/** One-based, as a person counts. */
const numbers = (pages: ReadonlySet<number>) => [...pages].map((page) => page + 1).sort((a, b) => a - b);

describe('what a tool takes of the file in view', () => {
  it('shows the document of each tool that asks about it, for its pages, its cuts or to look at', () => {
    const picks = (id: string) => picksOf(findQuickTool(id)!, windowOptions(findQuickTool(id)!));
    expect(['extract', 'resize', 'watermark'].map(picks)).toEqual(['pages', 'pages', 'pages']);
    expect(picks('split')).toBe('cuts');
    expect(['protect', 'unlock'].map(picks)).toEqual(['look', 'look']);
    // Those that ask nothing, or take no PDF, have no document to show.
    expect(['compress', 'rotate', 'sign', 'topdf'].map(picks)).toEqual([null, null, null, null]);
  });

  it('reads the pages from the list, and has nothing to do while there are none', () => {
    expect(extract(list(''), 8)).toMatchObject({ typed: '', trouble: null, ready: false, taken: 0 });
    const some = extract(list('1-3, 7'), 8);
    expect(numbers(some.chosen)).toEqual([1, 2, 3, 7]);
    expect(some).toMatchObject({ typed: '1-3, 7', trouble: null, ready: true, taken: 4 });
    expect(extract(list('1-x'), 8)).toMatchObject({ typed: '1-x', trouble: 'unread', ready: false, taken: 0 });
    expect(extract(list('9-12'), 8)).toMatchObject({ trouble: 'past', ready: false, taken: 0 });
    // A range is cut at the end of the file, as the work itself reads it.
    expect(extract(list('7-12'), 8)).toMatchObject({ trouble: null, ready: true, taken: 2 });
    expect(extract(whole('all'), 8)).toMatchObject({ typed: '1-8', ready: true, taken: 8 });
    expect(extract(whole('odd'), 8)).toMatchObject({ typed: '1, 3, 5, 7', taken: 4 });
    expect(extract(whole('even'), 1)).toMatchObject({ typed: '', trouble: null, ready: false, taken: 0 });
  });

  it('for several files, keeps what is said of the pages this one does not have', () => {
    // This file ends before the pages asked for: the others may have them.
    expect(extract(list('9-12'), 8, true)).toMatchObject({ trouble: null, ready: true, taken: 0, same: false });
    expect(extract(whole('all'), 8, true)).toMatchObject({ typed: '1-', same: false });
    expect(extract(list('2-3'), 8, true)).toMatchObject({ same: true, taken: 2 });
    // Every page but the second: in a longer file too.
    const every = extract(whole('all'), 4, true);
    const butTwo = pointedAt('pages', whole('all'), new Set([...every.chosen].filter((page) => page !== 1)), 4, true);
    expect(butTwo).toEqual(list('1, 3-'));
    expect(pagesOf(butTwo, 7)!.map((page) => page + 1)).toEqual([1, 3, 4, 5, 6, 7]);
    // For one file there is no such page, and the list ends where the file does.
    expect(pointedAt('pages', whole('all'), new Set([0, 2, 3]), 4, false)).toEqual(list('1, 3-4'));
  });

  it('whatever is pointed at is what the work is given, and a longer file keeps its own', () => {
    let state = 3;
    const roll = (sides: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * sides);
    };
    for (let round = 0; round < 200; round += 1) {
      const count = 1 + roll(20);
      const longer = count + roll(15);
      const several = roll(2) === 1;
      let options: unknown = [whole('all'), list(''), list('2-5, 9-'), list(`${count}-`)][roll(4)];
      const past = pagesOf(options, longer)?.filter((page) => page >= count) ?? [];
      for (let step = 0; step < 3; step += 1) {
        const chosen = new Set(Array.from({ length: count }, (_, page) => page).filter(() => roll(2) === 0));
        options = pointedAt('pages', options, chosen, count, several);
        const work = extract(options, count, several);
        expect([...work.chosen]).toEqual([...chosen]);
        expect(pagesOf(options, count) ?? []).toEqual([...chosen]);
        expect(work.trouble).toBeNull();
        expect((pagesOf(options, longer) ?? []).filter((page) => page >= count)).toEqual(several ? past : []);
      }
    }
  });

  it('takes a long list, and no longer', () => {
    const long = Array.from({ length: 9_000 }, (_, k) => k + 1).join(',');
    expect((typedList('pages', list(''), long) as { pages: PageChoice }).pages.list.length).toBeLessThanOrEqual(MAX_LIST);
    // Every other page of a file of ten thousand goes in whole.
    const alternate = pointedAt('pages', list(''), new Set(Array.from({ length: 5_000 }, (_, k) => k * 2)), 10_000, false) as { pages: PageChoice };
    expect(alternate.pages.list.length).toBeLessThanOrEqual(MAX_LIST);
    expect(typedList('pages', alternate, alternate.pages.list)).toEqual(alternate);
  });

  it('chooses the whole file, its odd or even pages, or none, in one go', () => {
    const paper = { paper: 'a4', ...list('3') };
    expect(wholeChoice(paper, 'odd')).toEqual({ paper: 'a4', ...whole('odd') });
    expect(wholeChoice(paper, null)).toEqual({ paper: 'a4', ...list('') });
  });
});

describe('where a split cuts the file in view', () => {
  it('starts whole, with nothing to do', () => {
    expect(windowOptions(findQuickTool('split')!)).toEqual({ how: 'ranges', every: 1, ranges: '' });
    expect(split({}, 8)).toMatchObject({ typed: '', trouble: null, ready: false, made: 0, taken: 8 });
  });

  it('reads the cuts from the parts and from "every so many pages"', () => {
    const parts = split({ ranges: '1-3, 6-' }, 8);
    expect(numbers(parts.chosen)).toEqual([3, 5]);
    expect(parts).toMatchObject({ typed: '1-3, 6-', ready: true, made: 2, taken: 6 });
    expect(parts.fileOf).toEqual([0, 0, 0, null, null, 1, 1, 1]);
    const pairs = split({ how: 'every', every: 2 }, 7);
    expect(numbers(pairs.chosen)).toEqual([2, 4, 6]);
    expect(pairs).toMatchObject({ typed: '1-2, 3-4, 5-6, 7', ready: true, made: 4 });
    // The whole file in one part is the file again; a part of it is not.
    expect(split({ how: 'every', every: 8 }, 8)).toMatchObject({ typed: '', ready: false });
    expect(split({ ranges: '1-8' }, 8)).toMatchObject({ typed: '1-8', ready: false, trouble: null });
    expect(split({ ranges: '1-3' }, 8)).toMatchObject({ ready: true, made: 1, taken: 3 });
    expect(split({ ranges: '1-3, x' }, 8)).toMatchObject({ trouble: 'unread', ready: false });
    expect(split({ ranges: '9-' }, 8)).toMatchObject({ trouble: 'past', ready: false });
    expect(split({ ranges: '9-' }, 8, true)).toMatchObject({ trouble: null, ready: true });
  });

  it('makes no more files than it says, and shows the pages of the rest as left out', () => {
    const long = split({ how: 'every', every: 1 }, MAX_SPLIT_PARTS + 200);
    expect(long).toMatchObject({ made: MAX_SPLIT_PARTS, taken: MAX_SPLIT_PARTS, ready: true });
    expect(long.fileOf!.slice(-200).every((file) => file === null)).toBe(true);
  });

  it('a cut made by hand is written in the parts, and goes on past the end for the longer files', () => {
    const cut = (after: number[], options: Partial<SplitOptions>, count: number, several: boolean) =>
      (pointedAt('cuts', { how: 'ranges', every: 1, ranges: '', ...options }, new Set(after.map((page) => page - 1)), count, several) as SplitOptions).ranges;
    expect(cut([3], {}, 8, false)).toBe('1-3, 4-8');
    expect(cut([3], {}, 8, true)).toBe('1-3, 4-');
    expect(cut([3, 6], { ranges: '1-3, 4-8, 9-12' }, 8, true)).toBe('1-3, 4-6, 7-8, 9-12');
    expect(cut([], { ranges: '1-3, 4-8' }, 8, false)).toBe('');
    expect(splitGroups({ how: 'ranges', every: 1, ranges: cut([3], {}, 8, true) }, 10)).toEqual([[0, 1, 2], [3, 4, 5, 6, 7, 8, 9]]);
    expect(cutEvery({ how: 'ranges', every: 1, ranges: '1-3' }, 4)).toEqual({ how: 'every', every: 4, ranges: '1-3' });
    expect(cutEvery({ how: 'every', every: 4, ranges: '1-3' }, null)).toEqual({ how: 'ranges', every: 4, ranges: '' });
  });
});

describe('what the button and the line above the pages say', () => {
  const words = (lang: Lang) => (key: TKey, params?: TParams) => translate(lang, key, params);
  const button = (id: string, lang: Lang, work: PageWork | null, files = 1) => doWords(findQuickTool(id)!, work, files, words(lang), lang);
  const line = (picks: 'pages' | 'cuts', lang: Lang, work: PageWork, count: number) => choiceWords(picks, work, count, words(lang), lang);

  it('counts in each language as it is counted there', () => {
    const say = (lang: Lang, noun: 'pages' | 'files') => [1, 2, 3, 10, 11, 100, 103].map((count) => counted(words(lang), lang, noun, count));
    expect(say('en', 'pages')).toEqual(['1 page', '2 pages', '3 pages', '10 pages', '11 pages', '100 pages', '103 pages']);
    expect(say('ar', 'pages')).toEqual(['صفحة واحدة', 'صفحتين', '3 صفحات', '10 صفحات', '11 صفحة', '100 صفحة', '103 صفحات']);
    expect(say('en', 'files')).toEqual(['1 file', '2 files', '3 files', '10 files', '11 files', '100 files', '103 files']);
    expect(say('ar', 'files')).toEqual(['ملف واحد', 'ملفين', '3 ملفات', '10 ملفات', '11 ملفًا', '100 ملف', '103 ملفات']);
  });

  it('says what will happen, and only names the job while there is nothing to do', () => {
    expect(button('extract', 'en', extract(list(''), 8))).toBe('Extract pages');
    expect(button('extract', 'en', extract(list('1-3'), 8))).toBe('Extract 3 pages');
    expect(button('extract', 'ar', extract(list('4'), 8))).toBe('استخراج صفحة واحدة');
    expect(button('extract', 'ar', extract(list('4-5'), 8))).toBe('استخراج صفحتين');
    expect(button('resize', 'en', extract(whole('all'), 8))).toBe('Resize 8 pages');
    expect(button('watermark', 'ar', extract(whole('all'), 12))).toBe('إضافة إلى 12 صفحة');
    expect(button('split', 'en', split({ ranges: '1-3, 4-8' }, 8))).toBe('Split into 2 files');
    expect(button('split', 'ar', split({ ranges: '1-3, 4-8' }, 8))).toBe('تقسيم إلى ملفين');
    expect(button('protect', 'en', null)).toBe('Run on 1 file');
    expect(button('protect', 'ar', null, 3)).toBe('تشغيل على 3 ملفات');
  });

  it('for several files, gives a number only where it is the same in each', () => {
    expect(button('extract', 'en', extract(list('2-3'), 8, true), 2)).toBe('Extract 2 pages from each file');
    expect(button('extract', 'en', extract(list('2-'), 8, true), 2)).toBe('Extract the chosen pages from each file');
    expect(button('resize', 'en', extract(whole('all'), 8, true), 2)).toBe('Resize the chosen pages in each file');
    expect(button('extract', 'ar', extract(whole('all'), 8, true), 2)).toBe('استخراج الصفحات المختارة من كل ملف');
    expect(button('split', 'en', split({ how: 'every', every: 2 }, 8, true), 2)).toBe('Split each file');
  });

  it('says how to choose until something is chosen, then how much is', () => {
    expect(line('pages', 'en', extract(list(''), 8), 8)).toBe('Click the pages you want, or press and sweep across them.');
    expect(line('pages', 'en', extract(list('1-3'), 8), 8)).toBe('3 of 8 chosen');
    expect(line('pages', 'ar', extract(list('1-3'), 8), 8)).toBe('المختار: 3 من 8');
    expect(line('cuts', 'en', split({}, 8), 8)).toBe('Click between two pages to cut there.');
    expect(line('cuts', 'en', split({ ranges: '1-3, 6-' }, 8), 8)).toBe('6 pages into 2 files');
    expect(line('cuts', 'ar', split({ ranges: '1-3, 4-8' }, 8), 8)).toBe('توزيع 8 صفحات على ملفين');
    expect(line('cuts', 'en', split({}, 1), 1)).toBe('This file has only one page, so there is nowhere to cut it.');
  });
});
