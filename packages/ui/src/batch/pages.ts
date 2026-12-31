/**
 * Which pages a batch step works on. The files of a batch are of any
 * length, so a choice is made once and read against each file: "every
 * page", "odd", "even", or a list such as `1-3, 5, 8-`, where a number past
 * a file's last page is simply not in that file (a range is cut at its
 * end) rather than an error for the whole batch.
 */

export type PageWhich = 'all' | 'odd' | 'even' | 'list';

export interface PageChoice {
  which: PageWhich;
  /** For `list`: `1-3, 5, 8-`, in Western or Arabic-Indic digits. */
  list: string;
}

export const ALL_PAGES: PageChoice = { which: 'all', list: '' };

/** Western digits for Arabic-Indic and Persian ones, a hyphen for dashes. */
function plain(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[–—]/g, '-');
}

/**
 * The pieces of a list as they were written: "1 - 3, 7 9-" is "1-3", "7"
 * and "9-". Two of them are parted by a comma or a semicolon of either
 * script, or by nothing but a space ("2 4" was read as page 2, and page 4
 * was left out without a word); a space beside a hyphen parts nothing.
 */
export function piecesOf(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .replace(/ ?([-–—]) ?/g, '$1')
    .split(/[,;،؛ ]+/)
    .filter(Boolean);
}

/** The parts of a list, each `[from, to]` one-based (`to` Infinity for "8-"); null when it does not read as pages. */
export function parseList(text: string): [number, number][] | null {
  const parts: [number, number][] = [];
  for (const piece of piecesOf(text)) {
    const match = /^(\d{1,6})?(-)?(\d{1,6})?$/.exec(plain(piece));
    if (!match || (!match[1] && !match[3])) return null;
    const from = match[1] ? Number(match[1]) : 1;
    const to = match[2] ? (match[3] ? Number(match[3]) : Infinity) : from;
    if (from < 1 || to < from) return null;
    parts.push([from, to]);
  }
  return parts.length > 0 ? parts : null;
}

/** Whether a choice can be read at all (a list that is a list). */
export function choiceValid(choice: PageChoice): boolean {
  return choice.which !== 'list' || parseList(choice.list) !== null;
}

/** The chosen pages of a file of `count` pages, zero-based and in order; null when the list does not read. */
export function choosePages(choice: PageChoice, count: number): number[] | null {
  const all = Array.from({ length: Math.max(0, count) }, (_, k) => k);
  switch (choice.which) {
    case 'all':
      return all;
    case 'odd':
      return all.filter((k) => k % 2 === 0);
    case 'even':
      return all.filter((k) => k % 2 === 1);
    case 'list': {
      const parts = parseList(choice.list);
      if (!parts) return null;
      const out = new Set<number>();
      for (const [from, to] of parts) {
        for (let page = from; page <= Math.min(to, count); page += 1) out.add(page - 1);
      }
      return [...out].sort((a, b) => a - b);
    }
  }
}

/** Pages one after the other, one-based; the end is Infinity when it is open ("8-"). */
export type PageRun = readonly [from: number, to: number];

/**
 * The shortest list that says `pages` (zero-based, in any order): "1-3, 7".
 * `choosePages` reads it back as the same pages. `past` is what the list
 * says besides about pages after these (`pastEnd`), joined to them where
 * they meet: "4-8" and "9-" are "4-".
 */
export function listOf(pages: Iterable<number>, past: readonly PageRun[] = []): string {
  const runs: PageRun[] = [...new Set(pages)].filter((page) => Number.isInteger(page) && page >= 0).map((page) => [page + 1, page + 1]);
  const joined: [number, number][] = [];
  for (const [from, to] of [...runs, ...past].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined.map(([from, to]) => (from === to ? `${from}` : `${from}-${to === Infinity ? '' : to}`)).join(', ');
}

/**
 * What a choice says about the pages after `count`, which a file of that
 * length cannot show. One choice serves every file of a job, so when the
 * pages of the file in view are chosen anew this is kept, and a longer file
 * loses nothing it was going to have. No list says "odd" for ever, so
 * nothing is kept of odd and even.
 */
export function pastEnd(choice: PageChoice, count: number): PageRun[] {
  const runs: readonly PageRun[] = choice.which === 'all' ? [[1, Infinity]] : choice.which === 'list' ? (parseList(choice.list) ?? []) : [];
  return runs.filter(([, to]) => to > count).map(([from, to]) => [Math.max(from, count + 1), to]);
}

/**
 * The pages a list asks for that a file of `count` pages does not have: "2,
 * 7" of a file of three lacks 7, and "2-7" lacks 4 to 7. A range open at its
 * end asks for what there is, so it lacks something only when it begins
 * after the last page.
 */
export function lacking(choice: PageChoice, count: number): PageRun[] {
  if (choice.which !== 'list') return [];
  return (parseList(choice.list) ?? [])
    .filter(([from, to]) => (to === Infinity ? from : to) > count)
    .map(([from, to]) => [Math.max(from, count + 1), to]);
}

/** A stored choice, checked. */
export function sanitizeChoice(raw: unknown, fallback: PageChoice = ALL_PAGES): PageChoice {
  const given = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const which = (['all', 'odd', 'even', 'list'] as const).find((w) => w === given.which) ?? fallback.which;
  const list = typeof given.list === 'string' ? given.list : fallback.list;
  return { which, list };
}
