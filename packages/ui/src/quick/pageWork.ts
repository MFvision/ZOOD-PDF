import { choosePages, listOf, parseList, pastEnd } from '../batch/pages';
import type { PageChoice, PageWhich } from '../batch/pages';
import { NOTHING_PAST, cutView, partsFor, partsPast } from './cuts';
import { splitGroups } from './plan';
import type { QuickTool, SplitOptions } from './plan';

/**
 * A quick tool whose window is the document itself: which of its pages the
 * tool takes, or where it cuts. The tool's options are the one truth, since
 * they are what runs. The pages pointed at and the list typed are two ways
 * to say them, both read from here and written back here, so they cannot
 * come apart.
 *
 * The options serve every file of the job, and only one of them is in view:
 * what they say about pages after its last one is kept (`pastEnd`).
 */

/** What is pointed at: the pages, the places to cut between them, or nothing where the tool takes the whole file. */
export type Picks = 'pages' | 'cuts' | 'look';

/** What the window of `tool` shows its document for; null for a tool that has no document to show. */
export function picksOf(tool: QuickTool, options: unknown): Picks | null {
  if (tool.mode !== 'ask' || tool.takes !== 'pdf') return null;
  if (tool.id === 'split') return 'cuts';
  return options && typeof options === 'object' && 'pages' in options ? 'pages' : 'look';
}

/** The longest list the field takes: every other page of a file of ten thousand. */
export const MAX_LIST = 40_000;

export interface PageWork {
  /** The pages chosen, or the pages cut after; zero-based, of the file in view. */
  chosen: ReadonlySet<number>;
  /** What the list says. */
  typed: string;
  /** What is wrong with the list: it does not read, or this file ends before any of its pages. */
  trouble: 'unread' | 'past' | null;
  /** Whether there is something to do. */
  ready: boolean;
  /** How many of this file's pages the tool takes. */
  taken: number;
  /** Whether every other file of the job gives as many (a list that ends says so, "every page" does not). */
  same: boolean;
  /** Split: which new file each page goes in, and how many there are. */
  fileOf: readonly (number | null)[] | null;
  made: number;
}

const pagesWork = (choice: PageChoice, count: number, several: boolean): PageWork => {
  const pages = choosePages(choice, count);
  const past = pastEnd(choice, count);
  const list = choice.which === 'list';
  const empty = list && choice.list.trim() === '';
  const elsewhere = several && (past.length > 0 || choice.which === 'even');
  const chosen = new Set(pages ?? []);
  return {
    chosen,
    typed: list ? choice.list : listOf(chosen, several ? past : []),
    trouble: empty ? null : pages === null ? 'unread' : list && chosen.size === 0 && !elsewhere ? 'past' : null,
    ready: chosen.size > 0 || elsewhere,
    taken: chosen.size,
    same: list && past.length === 0 && chosen.size > 0,
    fileOf: null,
    made: 0,
  };
};

/** The new files a split makes of a file of `count` pages, or null where its list makes none. */
const splitOf = (options: SplitOptions, count: number) => {
  const list = options.how === 'every' ? null : options.ranges.trim();
  const unread = !!list && parseList(list) === null;
  const groups = list === '' || unread ? null : splitGroups(options, count);
  return { list, unread, groups, view: cutView(groups, count) };
};

const cutsWork = (options: SplitOptions, count: number, several: boolean): PageWork => {
  const { list, unread, groups, view } = splitOf(options, count);
  const taken = view.fileOf.filter((file) => file !== null).length;
  // One new file of every page is the file again.
  const parted = !!groups && (groups.length > 1 || taken < count);
  return {
    chosen: view.cuts,
    typed: list !== null ? options.ranges : parted ? groups.map((pages) => listOf(pages)).join(', ') : '',
    trouble: unread ? 'unread' : list && !groups && !several ? 'past' : null,
    ready: several ? list !== '' && !unread : parted,
    taken,
    same: false,
    fileOf: view.fileOf,
    made: groups?.length ?? 0,
  };
};

/** What `options` say about a file of `count` pages; `several` when they are for other files too. */
export function pageWork(picks: Picks | null, options: unknown, count: number, several: boolean): PageWork | null {
  if (picks === 'pages') return pagesWork((options as { pages: PageChoice }).pages, count, several);
  if (picks === 'cuts') return cutsWork(options as SplitOptions, count, several);
  return null;
}

/** The options once `chosen` was pointed at in a file of `count` pages. */
export function pointedAt(picks: Picks, options: unknown, chosen: ReadonlySet<number>, count: number, several: boolean): unknown {
  if (picks === 'pages') {
    const { pages } = options as { pages: PageChoice };
    return { ...(options as object), pages: { which: 'list', list: listOf(chosen, several ? pastEnd(pages, count) : []) } };
  }
  const split = options as SplitOptions;
  const { list, view } = splitOf(split, count);
  return { ...split, how: 'ranges', ranges: partsFor(chosen, view, several ? partsPast(list, count) : NOTHING_PAST) };
}

/** The options once `text` was typed in the list. */
export function typedList(picks: Picks, options: unknown, text: string): unknown {
  const list = text.slice(0, MAX_LIST);
  if (picks === 'pages') return { ...(options as object), pages: { which: 'list', list } };
  return { ...(options as SplitOptions), how: 'ranges', ranges: list };
}

/** The options with every page chosen, the odd or the even ones, or none (`null`). */
export function wholeChoice(options: unknown, which: Exclude<PageWhich, 'list'> | null): unknown {
  return { ...(options as object), pages: { which: which ?? 'list', list: '' } };
}

/** The options with a cut every `every` pages, or nowhere (null). */
export function cutEvery(options: unknown, every: number | null): unknown {
  return { ...(options as SplitOptions), ...(every === null ? { how: 'ranges', ranges: '' } : { how: 'every', every }) };
}
