import type { ParagraphData, TextAlignment, TextDirection, TextLineData, TextLink } from '../core/types';
import type { Stretch } from './numbers';

/**
 * One paragraph of an export: its text in reading order, and how it sat on the
 * page. Always Warraq's own reading of the page — PDFium's text is in visual
 * order for Arabic and never reaches an export.
 */
export interface ExportParagraph {
  text: string;
  direction: TextDirection;
  alignment: TextAlignment;
  /** Points; null when the page gives no believable size (rotated text reports hundreds). */
  fontSize: number | null;
  /** The lines it was drawn on, with their boxes: where PowerPoint puts it. */
  lines?: readonly TextLineData[];
  /** The face the file names for it, when it names one. */
  font?: ExportFont;
  /** The stretches of `text` that link to a web or mail address. */
  links?: TextLink[];
  /** The stretches of `text` that are numbers standing from the left (`numbers.ts`). */
  numbers?: Stretch[];
}

/** A paragraph's face, as the file names it. */
export interface ExportFont {
  family: string;
  /** 100–900. */
  weight: number;
  italic: boolean;
}

/** Sizes outside this range are the core measuring something odd, not type. */
const BELIEVABLE_SIZE = { min: 4, max: 96 };

/** How much more space than usual above a line starts a new paragraph. */
const GAP = { sameBlock: 1.3, acrossBlocks: 1.15 };

/**
 * A line that starts a list item: a bullet — as text, or a symbol font's
 * private-use one — then a space.
 */
const LIST_ITEM = /^\s*[•◦▪▫■□●○‣⁃➢➤❖✓✔\uF0B7\uF06C\uF09F\uF0A7\uF06E\uF0A8\uF0D8\uF0E0\uF076\uF0FC]\s/u;

/** Combining marks (tashkeel) and format controls take no room on the line. */
const ZERO_WIDTH = /[\p{M}\p{Cf}]/gu;

function roomTaking(text: string): number {
  return text.replace(ZERO_WIDTH, '').length;
}

function finite(line: TextLineData): boolean {
  return [line.x, line.y, line.width, line.height].every(Number.isFinite) && line.height > 0;
}

/**
 * The core's paragraph a line belongs to: the smallest box around the line's
 * middle whose text contains the line's, or failing that the smallest box;
 * -1 for none.
 */
function blockOf(line: TextLineData, blocks: readonly ParagraphData[]): number {
  const cx = line.x + line.width / 2;
  const cy = line.y + line.height / 2;
  const slack = 1;
  let best = -1;
  let bestArea = Infinity;
  let bestHasText = false;
  blocks.forEach((block, index) => {
    const around =
      cx >= block.x - slack &&
      cx <= block.x + block.width + slack &&
      cy >= block.y - slack &&
      cy <= block.y + block.height + slack;
    if (!around) return;
    const hasText = block.text.includes(line.text.trim());
    const area = block.width * block.height;
    if ((hasText && !bestHasText) || (hasText === bestHasText && area < bestArea)) {
      best = index;
      bestArea = area;
      bestHasText = hasText;
    }
  });
  return best;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? null;
}

/** The usual distance from one line to the next, top to top; null for a single line. */
function linePitch(lines: readonly TextLineData[]): number | null {
  const steps: number[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const step = lines[i]!.y - lines[i - 1]!.y;
    if (step > 0) steps.push(step);
  }
  return median(steps);
}

/** The lines of one paragraph so far, and the core's paragraph each came from. */
interface Group {
  lines: TextLineData[];
  owners: number[];
}

/** What `continues` knows about the page. */
interface Page {
  blocks: readonly ParagraphData[];
  /** Each block's usual line spacing. */
  pitches: readonly (number | null)[];
  /** The lines their writer ended, where the core says so. */
  ended: ReadonlySet<TextLineData>;
  readings: readonly Reading[];
  /** The text goes where no page keeps its lines apart. */
  flowing: boolean;
}

const unspaced = (text: string) => text.replace(/\s+/g, '');

/**
 * Those of a block's `lines` that end where its text has a line break. The core
 * puts one where the writer ended a line and a space where the line only ran
 * out of room, which it tells from the room beside the line, from the words and
 * from the lines around. None where the lines are not the block's text letter
 * for letter: then they say nothing of each other.
 */
function endedByWriter(text: string, lines: readonly TextLineData[]): TextLineData[] {
  if (!text.includes('\n')) return [];
  const written = lines.map((line) => unspaced(line.text));
  if (written.join('') !== unspaced(text)) return [];
  const ends = new Set<number>();
  let at = 0;
  for (const own of text.split('\n')) ends.add((at += unspaced(own).length));
  at = 0;
  return lines.filter((_, k) => ends.has((at += written[k]!.length)));
}

/**
 * Whether `prev` stopped early: the first word of `next`, and the space before
 * it, would have fitted in the room left at the end of `prev` — so the line
 * did not wrap there; the paragraph ended. Measured with `next`'s own width per
 * character, and generously, because an estimate that errs the other way
 * breaks sentences in two.
 */
function endedEarly(prev: TextLineData, next: TextLineData, direction: TextDirection, left: number, right: number): boolean {
  const room = direction === 'rtl' ? prev.x - left : right - (prev.x + prev.width);
  const chars = roomTaking(next.text);
  if (room <= 0 || chars === 0) return false;
  const perChar = next.width / chars;
  const firstWord = next.text.trim().split(/\s+/u)[0] ?? '';
  const needed = (roomTaking(firstWord) + 1) * perChar;
  return room > needed * 1.2 + 1;
}

/** A sentence that begins after another on the same line, as only running text has. */
const SENTENCES = /\p{L}{2}[.!?\u061F]\s+\p{L}{2}/u;
const SENTENCE_END = /[.!?\u061F]["')\u00BB\u201D]?\s*$/u;
/** A telephone or account number by itself: no letter, and digits enough. */
const NUMBER_ALONE = /^(?=(?:\P{Nd}*\p{Nd}){6})[^\p{L}]+$/u;

/** The number of a list's item or a law's article: "3.2 ", "\u0662 - ", "3-2- ". */
const ITEM_NUMBER = /^\s*\p{Nd}{1,3}(?:[.-]\p{Nd}{1,3})*\s?[.)-]?\s+\p{L}/u;

/** What a text's words say of its lines. */
type Reading = 'sentences' | 'sentence' | undefined;

/**
 * Whether a block reads as running text: `sentences` that begin in the middle
 * of its lines, or one `sentence` that ends with its last line. Neither where a
 * line of it stopped early, as those of a list do.
 */
function reading(block: ParagraphData, lines: readonly TextLineData[]): Reading {
  if (lines.some((line, k) => k + 1 < lines.length && endedEarly(line, lines[k + 1]!, block.direction, block.x, block.x + block.width))) return undefined;
  if (SENTENCES.test(block.text.replace(/\n/g, '\u0000'))) return 'sentences';
  return SENTENCE_END.test(block.text) ? 'sentence' : undefined;
}

/**
 * Whether `next` goes on with what `prev` says, though the core takes `prev` for
 * ended: in a narrow column with free paper beside it nothing but the words
 * tells.
 */
function ranOn(prev: TextLineData, next: TextLineData, block: ParagraphData, reads: Reading): boolean {
  if (ITEM_NUMBER.test(next.text) || endedEarly(prev, next, block.direction, block.x, block.x + block.width)) return false;
  return reads === 'sentences' || (!SENTENCE_END.test(prev.text) && (reads === 'sentence' || /^\s*\p{Ll}/u.test(next.text)));
}

/** Whether `next` carries on the paragraph `group` holds, or starts a new one. */
function continues(group: Group, next: TextLineData, nextOwner: number, page: Page): boolean {
  const prev = group.lines[group.lines.length - 1]!;
  const prevOwner = group.owners[group.owners.length - 1]!;
  const prevBlock = page.blocks[prevOwner];
  const nextBlock = page.blocks[nextOwner];
  const sameBlock = prevOwner >= 0 && prevOwner === nextOwner;
  if (!finite(prev) || !finite(next)) return false;
  // The lines of an address, or a list of names, each as long as it is.
  if (sameBlock && page.ended.has(prev) && !ranOn(prev, next, prevBlock!, page.readings[prevOwner])) return false;
  if (page.flowing && NUMBER_ALONE.test(prev.text) && NUMBER_ALONE.test(next.text)) return false;
  // A list's next item is a paragraph of its own.
  if (LIST_ITEM.test(next.text)) return false;
  // Inside one of the core's paragraphs a change of direction is no break —
  // an Arabic line may open with an English word — but anywhere else it is.
  if (!sameBlock && next.direction !== prev.direction) return false;
  if (prevBlock && nextBlock && prevBlock.direction !== nextBlock.direction) return false;
  // Below the previous line and in the same column: not beside it, not above it.
  if (next.y < prev.y + prev.height * 0.5) return false;
  if (Math.min(prev.x + prev.width, next.x + next.width) <= Math.max(prev.x, next.x)) return false;
  // The same size of type.
  const tall = Math.max(prev.height, next.height);
  if (Math.abs(prev.height - next.height) > tall * 0.3) return false;
  if (prev.size && next.size && Math.abs(prev.size - next.size) > Math.max(prev.size, next.size) * 0.12) return false;
  // No more space above it than between the paragraph's own lines. Across two
  // of the core's paragraphs — which it sometimes cuts mid-sentence — only
  // when the spacing is plainly the same.
  const pitches = [page.pitches[prevOwner], page.pitches[nextOwner]].filter((p): p is number => typeof p === 'number');
  const usual = (sameBlock ? page.pitches[prevOwner] : pitches.length > 0 ? Math.min(...pitches) : null) ?? linePitch(group.lines) ?? tall * 1.5;
  if (next.y - prev.y > usual * (sameBlock ? GAP.sameBlock : GAP.acrossBlocks) + 0.5) return false;
  // Ragged or justified text shows a paragraph's end as a short line; centred
  // or end-aligned text does not, so there the spacing alone decides.
  const alignment = (prevBlock ?? nextBlock)?.alignment ?? 'start';
  if (alignment !== 'start' && alignment !== 'justify') return true;
  const around = [...group.lines, next, ...[prevBlock, nextBlock].filter((block): block is ParagraphData => block !== undefined)];
  const left = Math.min(...around.map((box) => box.x));
  const right = Math.max(...around.map((box) => box.x + box.width));
  return !endedEarly(prev, next, (prevBlock ?? nextBlock)?.direction ?? prev.direction, left, right);
}

/** The direction most of the paragraph's text runs in. */
function dominant(lines: readonly TextLineData[], fallback: TextDirection | undefined): TextDirection {
  let rtl = 0;
  let ltr = 0;
  for (const line of lines) {
    const weight = roomTaking(line.text);
    if (line.direction === 'rtl') rtl += weight;
    else ltr += weight;
  }
  if (rtl === ltr) return fallback ?? lines[0]?.direction ?? 'rtl';
  return rtl > ltr ? 'rtl' : 'ltr';
}

/**
 * A line's text without the spaces at its ends, and its links and numbers moved to match.
 */
export function trimLine(line: Pick<TextLineData, 'text' | 'links' | 'numbers'>): { text: string; links: TextLink[]; numbers?: Stretch[] } {
  const lead = line.text.length - line.text.trimStart().length;
  const text = line.text.trim();
  const links = (line.links ?? []).flatMap((link) => {
    const from = Math.max(0, link.from - lead);
    const to = Math.min(text.length, link.to - lead);
    return to > from ? [{ from, to, uri: link.uri }] : [];
  });
  const numbers = (line.numbers ?? []).map(([from, to]): Stretch => [Math.max(0, from - lead), Math.min(text.length, to - lead)]);
  return { text, links, ...(numbers.length > 0 ? { numbers } : {}) };
}

/** Lines made one paragraph's text, joined by a space, their links and numbers kept in place. */
function joinLines(lines: readonly TextLineData[]): { text: string; links: TextLink[]; numbers: Stretch[] } {
  let text = '';
  const links: TextLink[] = [];
  const numbers: Stretch[] = [];
  lines.forEach((line, k) => {
    const own = trimLine(line);
    if (k > 0) text += ' ';
    const at = text.length;
    // One link across a line break is one link, its break included.
    for (const link of own.links) {
      const last = links[links.length - 1];
      if (last && last.uri === link.uri && last.to === at - 1 && link.from === 0) last.to = at + link.to;
      else links.push({ from: at + link.from, to: at + link.to, uri: link.uri });
    }
    for (const [from, to] of own.numbers ?? []) numbers.push([at + from, at + to]);
    text += own.text;
  });
  return { text, links, numbers };
}

/**
 * The face and the size most of the letters of `lines` are set in, from what
 * the core says of each line (`export.lines`); undefined where it says nothing.
 */
export function ownType(lines: readonly Pick<TextLineData, 'text' | 'font' | 'size'>[]): { font?: ExportFont; size?: number } {
  const faces = new Map<string, { font: ExportFont; weight: number }>();
  const sizes = new Map<number, number>();
  for (const line of lines) {
    const weight = Math.max(1, roomTaking(line.text.trim()));
    if (line.font && line.font.family.trim().length > 0) {
      const key = `${line.font.family}|${line.font.weight}|${line.font.italic}`;
      const entry = faces.get(key) ?? { font: { family: line.font.family, weight: line.font.weight, italic: line.font.italic }, weight: 0 };
      entry.weight += weight;
      faces.set(key, entry);
    }
    if (typeof line.size === 'number' && Number.isFinite(line.size) && line.size > 0) {
      const size = Math.round(line.size * 100) / 100;
      sizes.set(size, (sizes.get(size) ?? 0) + weight);
    }
  }
  const font = [...faces.values()].sort((a, b) => b.weight - a.weight)[0]?.font;
  const size = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0];
  return { ...(font ? { font } : {}), ...(size !== undefined ? { size } : {}) };
}

/**
 * Paragraphs of a page, from the core's lines (in reading order) and the
 * paragraphs its editor finds.
 *
 * The editor's paragraphs are blocks for editing: a whole Word page of body
 * text comes back as one, and so does an invoice's column of labelled lines;
 * now and then one is cut mid-sentence. An export wants the paragraphs a
 * person sees, so the lines are grouped again: a new paragraph starts where a
 * line ended early, where there is more space than the lines' own spacing,
 * where the type changes size, and where the text changes direction or
 * column.
 *
 * `flowing`: the text goes where there is no page to keep its lines apart, so
 * a line its writer ended is a paragraph too. An address of four lines was one
 * line in Word (2027-01-02). Where the layout is kept, those lines stay one
 * text, broken where the page broke them.
 */
export function paragraphsOf(lines: readonly TextLineData[], blocks: readonly ParagraphData[], flowing = false): ExportParagraph[] {
  const usable = lines.filter((line) => line.text.trim().length > 0);
  const owners = usable.map((line) => (finite(line) ? blockOf(line, blocks) : -1));
  const owned = blocks.map((_, index) => usable.filter((_, i) => owners[i] === index));
  const page: Page = {
    blocks,
    pitches: owned.map(linePitch),
    ended: new Set(flowing ? blocks.flatMap((block, k) => endedByWriter(block.text, owned[k]!)) : []),
    readings: flowing ? blocks.map((block, k) => reading(block, owned[k]!)) : [],
    flowing,
  };

  const groups: Group[] = [];
  usable.forEach((line, i) => {
    const owner = owners[i]!;
    const group = groups[groups.length - 1];
    if (group && continues(group, line, owner, page)) {
      group.lines.push(line);
      group.owners.push(owner);
    } else {
      groups.push({ lines: [line], owners: [owner] });
    }
  });

  return groups.map((group) => {
    const block = blocks[group.owners.find((owner) => owner >= 0) ?? -1];
    // The paragraph's own lines say what it is set in. The editor's paragraph
    // is asked only where they do not: it may hold a heading and the body
    // under it, and its one face and size are then the heading's.
    const own = ownType(group.lines);
    const size = own.size ?? block?.fontSize;
    const font: ExportFont | undefined =
      own.font ?? (block?.fontFamily ? { family: block.fontFamily, weight: block.fontWeight ?? 400, italic: block.fontItalic ?? false } : undefined);
    const { text, links, numbers } = joinLines(group.lines);
    return {
      text,
      ...(links.length > 0 ? { links } : {}),
      ...(numbers.length > 0 ? { numbers } : {}),
      direction: dominant(group.lines, block?.direction),
      alignment: block?.alignment ?? 'start',
      fontSize: size !== undefined && size >= BELIEVABLE_SIZE.min && size <= BELIEVABLE_SIZE.max ? size : null,
      lines: group.lines,
      ...(font ? { font } : {}),
    };
  });
}
