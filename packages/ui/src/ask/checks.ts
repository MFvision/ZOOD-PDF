import { normalize } from '../ai/chat/commands';
import { translate } from '../i18n/messages';
import type { Journal } from './journal';
import { cellText, splitTable } from './research';
import type { WebHit, WebPage } from './research';

/**
 * The proof behind each tick.
 *
 * Until 0.4.38 a step of a request was ticked when its lane stopped
 * working, whatever had come of it: a search that found nothing, an answer
 * cut in the middle and a file that was never written all got the same
 * tick. Now a step is done only when what it was to produce is there and
 * holds: the answer is written to its end, the search found pages and every
 * row of its table leads to one of them, the file is on the disk and opens,
 * the fact reads back from memory, the quick tool made its files. Anything
 * else is a cross with the reason beside it, and the rest of the request
 * still runs.
 *
 * Everything here is plain code over what the step left behind — no model
 * is asked whether it did well.
 */

/** How a step ended: done and proven, not done (with the reason), or stopped by the person. */
export type StepEnd = 'done' | 'failed' | 'stopped';

/** A file a step made. */
export interface MadeFile {
  path: string;
  name: string;
}

/** What the host found of a file Ask ZOOD made (`ask/made.rs`). */
export interface MadeCheck {
  name: string;
  exists: boolean;
  bytes: number;
  opens: boolean;
  why: string;
}

/** What a quick tool started for a step reported (`quick.rs`, `ask://tool-done`). */
export interface ToolDone {
  ticket: number;
  tool: string;
  made: MadeFile[];
  failed: number;
  /** Its window went before it reported anything. */
  closed: boolean;
}

/** A step's end and the few words beside its mark: the proof of a tick, the reason of a cross. */
export interface Verdict {
  end: StepEnd;
  note: string;
  files?: MadeFile[];
}

type Language = 'ar' | 'en';

const done = (note = '', files?: MadeFile[]): Verdict => ({ end: 'done', note, ...(files?.length ? { files } : {}) });
const failed = (note: string, files?: MadeFile[]): Verdict => ({ end: 'failed', note, ...(files?.length ? { files } : {}) });

/** A time as a clock reads it: 0:42, 3:05. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** A size in the words a person reads: 12 KB, 3.4 MB. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ------------------------------------------------------------------ answers */

const ARABIC_LETTER = /[ء-ي]/g;
const LATIN_LETTER = /[A-Za-z]/g;
// The request itself asks for another language, or for something written in one: its answer may be in it.
const OTHER_LANGUAGE =
  /\b(?:arabic|english|french|spanish|german|urdu|hindi|turkish|translate|translation|formula|code|command|email address|link|url)\b|(?:انجليزي|انقليزي|انكليزي|الانجليزيه|عربي|العربيه|فرنسي|اردو|ترجم|ترجمه|معادله|كود|رابط)/;

/** What is wrong with a written answer, when something is. */
export type AnswerFault = 'empty' | 'time' | 'cut' | 'language';

/**
 * Whether an answer holds: something was written, the engine was not
 * stopped by its time limit, the reply was not cut at its length, and it is
 * in the language the person used (unless they asked for another).
 */
export function answerFault(
  written: string,
  asked: string,
  language: Language,
  how: { cutOff?: boolean; timedOut?: boolean } = {},
): AnswerFault | null {
  const text = written.trim();
  if (!text) return 'empty';
  if (how.timedOut) return 'time';
  if (how.cutOff) return 'cut';
  if (OTHER_LANGUAGE.test(normalize(asked))) return null;
  const arabic = text.match(ARABIC_LETTER)?.length ?? 0;
  const latin = text.match(LATIN_LETTER)?.length ?? 0;
  // A few words say little about the language: a name, a shortcut, a number.
  if (arabic + latin < 80) return null;
  const share = arabic / (arabic + latin);
  if (language === 'ar' && share < 0.15) return 'language';
  if (language === 'en' && share > 0.6) return 'language';
  return null;
}

/** The share of Arabic letters in `text`: which of two answers is nearer the person's language. */
export function arabicShare(text: string): number {
  const arabic = text.match(ARABIC_LETTER)?.length ?? 0;
  const latin = text.match(LATIN_LETTER)?.length ?? 0;
  return arabic + latin === 0 ? 0 : arabic / (arabic + latin);
}

/** An answer's end: a tick when it holds, a cross that says what is wrong. */
export function answerVerdict(fault: AnswerFault | null, language: Language, minutes = 0): Verdict {
  if (fault === 'empty') return failed(translate(language, 'ask.check.answer.empty'));
  if (fault === 'time') return failed(translate(language, 'ask.check.answer.time', { minutes: Math.max(1, minutes) }));
  if (fault === 'cut') return failed(translate(language, 'ask.check.answer.cut'));
  return done();
}

/* ------------------------------------------------------------------- search */

const ADDRESS = /https?:\/\/[^\s)<>\]|]+/i;

/** An address as it is compared: no scheme, no "www.", no fragment, no slash at its end. */
function plainAddress(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/#.*$/, '')
    .replace(/[/.,;]+$/, '')
    .toLowerCase();
}

/** The site of an address: its host without "www.". */
function hostOf(url: string): string {
  return plainAddress(url).split(/[/?]/)[0] ?? '';
}

// A row names its source by number: [2], (2), or the number alone in its link cell.
const SOURCE_NUMBER = /\[(\d{1,2})\]|^\(?(\d{1,2})\)?$/;
const LINK_HEADER = /^(?:link|links|url|source|sources|website|site|address|الرابط|رابط|المصدر|مصدر|الموقع|العنوان)$/;

/** The words of a name that tell it apart: three letters or more, and its numbers. */
function nameWords(name: string): string[] {
  return normalize(name)
    .split(' ')
    .filter((word) => word.length >= 3 || /\d/.test(word));
}

/** What a result says, as it is searched for a row's name: its title, its line and the page read from it. */
function sourceText(hit: WebHit, page: WebPage | null | undefined): string {
  return normalize(`${hit.title} ${hit.snippet} ${page?.title ?? ''} ${page?.text ?? ''}`);
}

export interface TiedRows {
  /** The answer, its table holding only the rows tied to a page that was found, each with that page's address. */
  answer: string;
  /** Whether the answer has a table at all. */
  table: boolean;
  /** Rows kept. */
  rows: number;
  /** Rows left out: nothing that was found backs them. */
  dropped: number;
}

/**
 * The research answer with every row of its table tied to a page that was
 * really found. A small model now and then writes an address that looks
 * right and leads nowhere, or no address at all; a row is kept only when it
 * can be tied to something the search returned:
 *
 * - its address is one of the results', or stands in a page that was read:
 *   kept as written;
 * - its address is on a result's site but is no page that was found: it
 *   gets that result's own address;
 * - it names its source by number ("[2]"): it gets that result's address;
 * - it gives no source: it is tied by its name to the result that mentions
 *   it;
 * - otherwise it is left out.
 */
export function tieRows(answer: string, hits: readonly WebHit[], pages: readonly (WebPage | null)[]): TiedRows {
  const parts = splitTable(answer);
  if (!parts) return { answer, table: false, rows: 0, dropped: 0 };
  const [header = [], ...rows] = parts.rows;
  const known = new Set(hits.map((hit) => plainAddress(hit.url)));
  const texts = hits.map((hit, k) => sourceText(hit, pages[k]));
  const read = pages.map((page) => (page?.text ?? '').toLowerCase());
  let linkAt = header.findIndex((cell) => LINK_HEADER.test(normalize(cellText(cell))));
  const kept: string[][] = [];
  const links: string[] = [];
  let dropped = 0;
  for (const row of rows) {
    const cells = row.map((cell) => cellText(cell));
    const written = cells.map((cell) => cell.match(ADDRESS)?.[0]).find(Boolean);
    let link: string | null = null;
    if (written) {
      const plain = plainAddress(written);
      if (known.has(plain) || read.some((text) => text.includes(plain))) link = written;
      else {
        const host = hostOf(written);
        const same = hits.find((hit) => hostOf(hit.url) === host);
        if (same) link = same.url;
      }
    }
    if (!link) {
      // Its source by number, in the link cell or anywhere in the row.
      const cell = linkAt >= 0 ? (cells[linkAt] ?? '') : '';
      const number = SOURCE_NUMBER.exec(cell) ?? cells.map((one) => /\[(\d{1,2})\]/.exec(one)).find(Boolean) ?? null;
      const hit = number ? hits[Number(number[1] ?? number[2]) - 1] : undefined;
      if (hit) link = hit.url;
    }
    if (!link) {
      // By its name: the result that says every telling word of it.
      const words = nameWords(cells[0] ?? '');
      const at = words.length ? texts.findIndex((text) => words.every((word) => text.includes(word))) : -1;
      if (at >= 0) link = hits[at]!.url;
    }
    if (!link) {
      dropped += 1;
      continue;
    }
    kept.push(row);
    links.push(link);
  }
  if (kept.length === 0) return { answer, table: true, rows: 0, dropped };
  // The link column holds the address that was proven; a table without one gets it.
  const arabic = /[؀-ۿ]/.test(answer);
  const head = [...header];
  if (linkAt < 0) {
    linkAt = head.length;
    head.push(arabic ? 'الرابط' : 'Link');
  }
  const body = kept.map((row, i) => {
    const next = [...row];
    while (next.length < head.length) next.push('');
    next[linkAt] = links[i]!;
    return next;
  });
  const line = (cells: readonly string[]) => `| ${cells.map((cell) => cell.replace(/\|/g, '/')).join(' | ')} |`;
  const table = [line(head), line(head.map(() => '---')), ...body.map(line)].join('\n');
  return {
    answer: [parts.before, table, parts.after].filter(Boolean).join('\n\n'),
    table: true,
    rows: kept.length,
    dropped,
  };
}

// The line that names the one to choose: "Best pick: …", «الأفضل: …».
const BEST_LINE =
  /^[\s>*_#-]*(?:best (?:pick|choice|option|deal|value)|my pick|top pick|recommendation|recommended|ال[أا]فضل|[أا]فضل (?:خيار|اختيار|صفقة|صفقه)|الخيار ال[أا]فضل)[\s*_]*[:：-]/i;

/** The best-pick line of a research answer, when it has one that names a row of its table. */
export function bestPick(answer: string): string | null {
  const parts = splitTable(answer);
  if (!parts) return null;
  const names = parts.rows.slice(1).map((row) => nameWords(cellText(row[0] ?? '')));
  for (const raw of `${parts.after}\n${parts.before}`.split('\n')) {
    const line = raw.trim();
    if (!line || !BEST_LINE.test(line)) continue;
    const said = normalize(line);
    // It names a row: a telling word of a row's name, and for a longer name two.
    const named = names.some((words) => {
      const hit = words.filter((word) => said.includes(word)).length;
      return words.length > 0 && hit >= Math.min(2, words.length);
    });
    if (named) return line.replace(/^[\s>*_#-]+/, '').replace(/\*\*/g, '');
  }
  return null;
}

/**
 * The answer with its best-pick line set: `pick` right after the table, and
 * any such line that was there taken out (one that names no row of the
 * table, or the one `pick` is). With no table the answer is as it was.
 */
export function withBestPick(answer: string, pick: string | null): string {
  const lines = answer.replace(/\r\n?/g, '\n').split('\n');
  const start = lines.findIndex((line) => line.trim().startsWith('|'));
  if (start < 0) return answer;
  let end = start;
  while (end < lines.length && lines[end]!.trim().startsWith('|')) end += 1;
  const rest = (part: string[]) =>
    part
      .filter((line) => !BEST_LINE.test(line.trim()))
      .join('\n')
      .trim();
  return [rest(lines.slice(0, start)), lines.slice(start, end).join('\n'), pick?.trim() ?? '', rest(lines.slice(end))].filter(Boolean).join('\n\n');
}

/** The rows of the answer's table by their names: what a best pick may be chosen from. */
export function rowNames(answer: string): string[] {
  const parts = splitTable(answer);
  if (!parts) return [];
  return parts.rows
    .slice(1)
    .map((row) => cellText(row[0] ?? '').replace(/\s+/g, ' ').trim())
    .filter((name) => name.length > 0 && name.length <= 120);
}

/** A grammar that lets the model write only "<a row's name> — <a reason in a line>". */
export function bestPickGrammar(names: readonly string[]): string {
  const literal = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return [
    'root ::= name " — " reason',
    `name ::= ${names.map(literal).join(' | ')}`,
    'reason ::= [^\\n]+',
  ].join('\n');
}

/** The messages that ask for the best pick alone, from the table already written. */
export function bestPickMessages(asked: string, answer: string, language: Language): { role: 'system' | 'user'; content: string }[] {
  const parts = splitTable(answer);
  const table = (parts?.rows ?? []).map((row) => row.map((cell) => cellText(cell)).join(' | ')).join('\n');
  return [
    {
      role: 'system',
      content: [
        'You are Ask ZOOD. Below is a table you made from a web search for a person. Choose the ONE row that fits their request best.',
        'Reply with that row\'s name exactly as written in its first column, then " — ", then the reason in one short sentence, from what the table shows. Never invent a price or a fact.',
        language === 'ar' ? 'Write the reason in Arabic.' : 'Write the reason in English.',
      ].join('\n'),
    },
    { role: 'user', content: `Request: ${asked.trim()}\n\nTable:\n${table}` },
  ];
}

export interface Researched {
  /** Results the search returned. */
  results: number;
  /** Pages opened and read. */
  read: number;
  tied: TiedRows;
  /** The written answer is empty. */
  empty: boolean;
}

/** A search's end: a tick with what it stands on, a cross when it stands on nothing. */
export function researchVerdict(found: Researched, language: Language): Verdict {
  if (found.results === 0) return failed(translate(language, 'ask.check.web.nothing'));
  if (found.empty) return failed(translate(language, 'ask.check.answer.empty'));
  const { tied } = found;
  if (tied.table && tied.rows === 0) return failed(translate(language, 'ask.check.web.untied'));
  const base = tied.table
    ? translate(language, 'ask.check.web.okTable', { results: found.results, read: found.read, rows: tied.rows })
    : translate(language, 'ask.check.web.ok', { results: found.results, read: found.read });
  return done(tied.dropped > 0 ? `${base} ${translate(language, 'ask.check.web.dropped', { dropped: tied.dropped })}` : base);
}

/* -------------------------------------------------------------------- files */

/** A made file's end: a tick when it is on the disk and opens, a cross that says which of the two it is not. */
export function fileVerdict(check: MadeCheck | null, file: MadeFile, language: Language): Verdict {
  if (!check || !check.exists) return failed(translate(language, 'ask.check.file.missing', { name: file.name }));
  if (check.bytes === 0) return failed(translate(language, 'ask.check.file.empty', { name: file.name }));
  if (!check.opens) return failed(translate(language, 'ask.check.file.broken', { name: file.name }), [file]);
  return done(translate(language, 'ask.check.file.ok', { name: file.name, size: sizeWords(check.bytes) }), [file]);
}

/* --------------------------------------------------------------------- facts */

/** A kept fact's end: a tick when it reads back from memory as it was said. */
export function factVerdict(fact: string, journal: Journal, language: Language): Verdict {
  const key = normalize(fact.trim().slice(0, 400));
  const kept = key !== '' && journal.facts.some((one) => normalize(one.text) === key);
  return kept ? done(translate(language, 'ask.check.fact.ok')) : failed(translate(language, 'ask.check.fact.lost'));
}

/* --------------------------------------------------------------------- tools */

/**
 * A quick tool's end. `report` is what its window reported; null when
 * nothing came in the time it had (`minutes`). `broken`: made files that do
 * not open.
 */
export function toolVerdict(report: ToolDone | null, language: Language, minutes: number, broken: readonly MadeFile[] = []): Verdict {
  if (!report) return failed(translate(language, 'ask.check.tool.time', { minutes: Math.max(1, minutes) }));
  const made = report.made;
  if (report.closed && made.length === 0) return failed(translate(language, 'ask.check.tool.closed'));
  if (made.length === 0)
    return failed(report.failed > 0 ? translate(language, 'ask.check.tool.failed', { failed: report.failed }) : translate(language, 'ask.check.tool.nothing'));
  if (broken.length > 0) return failed(translate(language, 'ask.check.file.broken', { name: broken[0]!.name }), made);
  if (report.failed > 0) return failed(translate(language, 'ask.check.tool.some', { count: made.length, failed: report.failed }), made);
  return done(translate(language, 'ask.check.tool.ok', { count: made.length }), made);
}

/* --------------------------------------------------------------------- tally */

/** How many steps are done, of how many: the request's last line. */
export function tally(ends: readonly (StepEnd | null | undefined)[], steps: number): { done: number; of: number } {
  return { done: ends.slice(0, steps).filter((end) => end === 'done').length, of: steps };
}
