import type { TextLineData, TextLink, TextRunData } from '../core/types';
import type { Stretch } from './numbers';
import { ownType, trimLine } from './paragraphs';
import type { ExportFont } from './paragraphs';

/**
 * Words set in something else than the rest of their paragraph: a bold name,
 * a red amount, a raised 2. The core says how each stretch of a line is set
 * (`export.lines`, `runs`); here that becomes what most of it is set in, and
 * the stretches that differ from that with only what differs. Until
 * 2026-12-31 a paragraph had one look, and those words came out plain.
 */

/**
 * A line round letters: its colour (`RRGGBB`), and whether nothing is seen in
 * them but what is behind them.
 */
export interface Outline {
  color: string;
  hollow: boolean;
}

/** What a stretch has of its own; what is absent is as the rest of its paragraph. */
export interface OwnLook {
  font?: ExportFont;
  /** Points. */
  size?: number;
  /** `RRGGBB`. */
  color?: string;
  /** A line round its letters; null for none, where the rest have one. */
  outline?: Outline | null;
  /** Above the line (a power, a footnote's number), or under it. */
  raised?: 1 | -1;
  /** A line under it, or through it. */
  underline?: true;
  strike?: true;
}

/** Letters `from` up to `to` of a text, and what they have of their own. */
export interface OwnRun {
  from: number;
  to: number;
  look: OwnLook;
}

/** What most of some text is set in. */
export interface MainLook {
  font?: ExportFont;
  size?: number;
  color?: string;
  /** The colour of the line round its letters, as `TextRunData` has it. */
  outline?: string;
}

/** Sizes and colours closer than this are the same to a reader, and a run each would only be in the way. */
const SAME = { size: 0.25, channel: 16 };

const sameFont = (a: ExportFont | undefined, b: ExportFont | undefined) => a?.family === b?.family && a?.weight === b?.weight && a?.italic === b?.italic;

const channels = (color: string) => [0, 2, 4].map((k) => parseInt(color.slice(k, k + 2), 16));

/** Whether two colours are at most `far` apart in each of red, green and blue. */
export function near(a: string, b: string, far: number = SAME.channel): boolean {
  const [one, other] = [channels(a), channels(b)];
  return one.every((v, k) => Math.abs(v - other[k]!) <= far);
}

/** Whether words in `color` can be read on `paper` (white when not given). */
export function readable(color: string, paper = 'FFFFFF'): boolean {
  const light = (c: string) => {
    const [r, g, b] = channels(c) as [number, number, number];
    return 0.299 * r + 0.587 * g + 0.114 * b;
  };
  return Math.abs(light(color) - light(paper)) > 40;
}

/**
 * The colour some text is given: `ink` as the drawn page shows it, spelt as
 * the file says it (`main`) when the two agree; with no drawing to ask, the
 * file's own when it can be read on `paper`.
 */
export function shownColor(ink: string | null | undefined, main: string | undefined, paper?: string): string {
  if (ink) return main && near(ink, main, 40) ? main : ink;
  return ink === undefined && main && readable(main, paper) ? main : '000000';
}

/** How far a fill may be from what is behind it, in each of red, green and blue, and not be seen there. */
const UNSEEN = 40;

/**
 * The line round letters filled with `color` on `ground`: outline letters, a
 * heading's as a rule, came out filled, in the grey their thin line has in a
 * picture of the page (L198). Undefined where there is none to be seen.
 */
export function outlineOf(color: string | undefined, outline: string | undefined, ground: string): Outline | undefined {
  if (!outline || near(outline, ground)) return undefined;
  if (!color || color === outline) return { color: outline, hollow: true };
  // A fill in the ground's colour is left out: LibreOffice draws the fill of
  // letters that have one and no line round them, and the words were gone.
  return { color: outline, hollow: near(color, ground, UNSEEN) };
}

/** `runs` with the line round their letters as it is seen on `ground`. `main` is what the rest of the text is set in. */
export function outlinedRuns(runs: readonly OwnRun[], main: MainLook, ground: string): OwnRun[] {
  return runs.map((run) => {
    const outline = run.look.outline;
    if (!outline) return run;
    const { outline: _, ...look } = run.look;
    const seen = outlineOf(look.color ?? main.color, outline.color, ground);
    return { ...run, look: seen ? { ...look, outline: seen } : look };
  });
}

/** `runs` without the colours that could not be read on `paper`. Hollow letters have none. */
export function readableRuns(runs: readonly OwnRun[], paper?: string): OwnRun[] {
  return runs.map((run) => (run.look.color && !run.look.outline?.hollow && !readable(run.look.color, paper) ? { ...run, look: { ...run.look, color: '000000' } } : run));
}

type Line = Pick<TextLineData, 'text' | 'font' | 'size' | 'runs'>;

/** What most of the letters of `lines` are set in. */
export function mainLook(lines: readonly Line[]): MainLook {
  const colors = new Map<string, number>();
  const outlines = new Map<string | undefined, number>();
  const pieces: Line[] = [];
  for (const line of lines) {
    for (const run of line.runs ?? []) {
      const text = line.text.slice(run.from, run.to);
      const letters = text.replace(/\s/g, '').length;
      if (run.color && letters > 0) colors.set(run.color, (colors.get(run.color) ?? 0) + letters);
      if (letters > 0) outlines.set(run.outline, (outlines.get(run.outline) ?? 0) + letters);
      if (!run.raised) pieces.push({ text, font: run.font, size: run.size });
    }
  }
  const color = [...colors].sort((a, b) => b[1] - a[1])[0]?.[0];
  const outline = [...outlines].sort((a, b) => b[1] - a[1])[0]?.[0];
  // The line's own word on it first: it is what the rest of the export goes by.
  const own = ownType(lines);
  const other = own.font && own.size !== undefined ? {} : ownType(pieces);
  const [font, size] = [own.font ?? other.font, own.size ?? other.size];
  return { ...(font ? { font } : {}), ...(size !== undefined ? { size } : {}), ...(color ? { color } : {}), ...(outline ? { outline } : {}) };
}

/** A word of Arabic: its letters join, and are cut from each other when a run ends between them. */
const ARABIC_WORD = /[\p{Script=Arabic}\p{Mn}\u0640\u200C\u200D]+/gu;

/** `runs` with no Arabic word in two of them: it goes whole to the one that holds most of it. */
function wholeWords(text: string, runs: readonly TextRunData[]): TextRunData[] {
  if (runs.length < 2) return [...runs];
  const out = runs.map((run) => ({ ...run }));
  for (const word of text.matchAll(ARABIC_WORD)) {
    const [from, to] = [word.index, word.index + word[0].length];
    const over = out.filter((run) => run.from < to && run.to > from);
    if (over.length < 2) continue;
    const share = (run: TextRunData) => Math.min(run.to, to) - Math.max(run.from, from);
    const most = over.reduce((a, b) => (share(b) > share(a) ? b : a));
    for (const run of over) {
      if (run === most) continue;
      if (run.from < from) run.to = from;
      else if (run.to > to) run.from = to;
      else run.to = run.from;
    }
    most.from = Math.min(most.from, from);
    most.to = Math.max(most.to, to);
  }
  return out.filter((run) => run.to > run.from);
}

/** The stretches of `line`'s trimmed text that are not set as `main`. */
export function ownRuns(line: Pick<TextLineData, 'text' | 'runs'>, main: MainLook): OwnRun[] {
  const lead = line.text.length - line.text.trimStart().length;
  const end = line.text.trim().length;
  const out: OwnRun[] = [];
  for (const run of wholeWords(line.text, line.runs ?? [])) {
    const from = Math.max(0, run.from - lead);
    const to = Math.min(end, run.to - lead);
    if (to <= from) continue;
    const look: OwnLook = {};
    if (run.font && !sameFont(run.font, main.font)) look.font = run.font;
    if (run.raised) look.raised = run.raised > 0 ? 1 : -1;
    else if (main.size !== undefined && Math.abs(run.size - main.size) > SAME.size) look.size = run.size;
    if (run.color && main.color && !near(run.color, main.color)) look.color = run.color;
    if (run.outline !== main.outline && (run.outline || main.outline)) look.outline = run.outline ? { color: run.outline, hollow: run.outline === (run.color ?? run.outline) } : null;
    if (run.underline) look.underline = true;
    if (run.strike) look.strike = true;
    if (Object.keys(look).length > 0) add(out, { from, to, look });
  }
  return out;
}

function alike(a: OwnLook, b: OwnLook): boolean {
  return sameFont(a.font, b.font) && a.size === b.size && a.color === b.color && a.outline?.color === b.outline?.color && (a.outline === null) === (b.outline === null) && a.raised === b.raised && a.underline === b.underline && a.strike === b.strike;
}

/** Puts `run` after the others, as one with the last where they meet and look the same. */
function add(runs: OwnRun[], run: OwnRun): void {
  const last = runs[runs.length - 1];
  if (last && last.to === run.from && alike(last.look, run.look)) last.to = run.to;
  else runs.push(run);
}

/** The runs of lines joined into one text by a space each (`joinLines`). */
export function joinedRuns(lines: readonly Pick<TextLineData, 'text' | 'runs' | 'links'>[], main: MainLook): OwnRun[] {
  const out: OwnRun[] = [];
  let at = 0;
  lines.forEach((line, k) => {
    // The space between two lines, when what it stands between is alike.
    const last = out[out.length - 1];
    const own = ownRuns(line, main);
    if (k > 0) {
      const first = own[0];
      if (last && first && last.to === at && first.from === 0 && alike(last.look, first.look)) last.to += 1;
      at += 1;
    }
    for (const run of own) add(out, { ...run, from: at + run.from, to: at + run.to });
    at += trimLine(line).text.length;
  });
  return out;
}

/**
 * The runs of a table cell, whose text the core puts together from the lines
 * in it: each stretch that differs, looked for in the cell's text in order.
 */
export function cellRuns(text: string, lines: readonly Pick<TextLineData, 'text' | 'runs'>[], main: MainLook): OwnRun[] {
  const out: OwnRun[] = [];
  let after = 0;
  for (const line of lines) {
    const own = line.text.trim();
    const whole = text.indexOf(own, after);
    for (const run of ownRuns(line, main)) {
      const piece = own.slice(run.from, run.to);
      const lead = piece.length - piece.trimStart().length;
      const words = piece.trim();
      const from = whole >= 0 ? whole + run.from + lead : text.indexOf(words, after);
      if (words.length === 0 || from < 0) continue;
      out.push({ from, to: from + words.length, look: run.look });
      after = from + words.length;
    }
    if (whole >= 0) after = Math.max(after, whole + own.length);
  }
  return out;
}

/** A stretch of text that is linked, or looks, as one. */
export interface StyledPiece {
  text: string;
  uri?: string;
  look?: OwnLook;
  /** A number that stands from the left (`numbers.ts`). */
  number?: true;
}

/** `text` cut where its links, its own-looking stretches and its numbers that stand from the left start and end. */
export function styledPieces(
  text: string,
  links: readonly TextLink[] | undefined,
  runs: readonly OwnRun[] | undefined,
  numbers: readonly Stretch[] = [],
): StyledPiece[] {
  const cuts = new Set([0, text.length]);
  for (const { from, to } of [...(links ?? []), ...(runs ?? []), ...numbers.map(([from, to]) => ({ from, to }))]) {
    for (const cut of [from, to]) if (cut > 0 && cut < text.length) cuts.add(cut);
  }
  const at = [...cuts].sort((a, b) => a - b);
  return at.slice(0, -1).map((from, k) => {
    const to = at[k + 1]!;
    const uri = links?.find((l) => l.from <= from && l.to >= to)?.uri;
    const look = runs?.find((r) => r.from <= from && r.to >= to)?.look;
    const number = numbers.some(([a, b]) => a <= from && b >= to);
    return { text: text.slice(from, to), ...(uri ? { uri } : {}), ...(look ? { look } : {}), ...(number ? { number } : {}) };
  });
}
