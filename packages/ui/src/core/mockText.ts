import type { ParagraphInfo, TextAlignment, TextDirection, TextLine } from './types';

/**
 * The mock core's text: the blocks of each page, and the `text.*` operations
 * on them (`packages/core/API.md`), done simply. A letter is half its size
 * wide, a line a fifth taller than its letters, and nothing is shaped. It is
 * here so the interface can be built and tried without the built engine, and
 * so the unit tests drive the real calls.
 */

export interface MockBlock {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  direction: TextDirection;
  alignment: TextAlignment;
  size: number;
  lines: number;
  added: boolean;
  movable: boolean;
  /** The width its lines are kept to; `null` where they run on into the free room. */
  run: number | null;
}

interface PageBox {
  width: number;
  height: number;
}

/** What the mock writes in front of its blocks in a "saved" file, and looks for when it opens one. */
const MARK = '% warraq mock save ';
const LETTER = 0.5;
const LINE = 1.2;
/** The margin lines stop at, in points. */
const MARGIN = 36;
/** A saved mock file with more than this is not one of ours. */
const MAX_BLOCKS = 500;

export function mockError(code: string, message: string): Error {
  const error = new Error(`${code}: ${message}`) as Error & { code: string };
  error.code = code;
  return error;
}

const isRtl = (text: string) => /[\u0590-\u08ff]/.test(text);
const widthOf = (text: string, size: number) => [...text].length * size * LETTER;

/** The words of `text` in lines no wider than `width`, a word longer than that on a line of its own. */
function wrap(text: string, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const longer = line === '' ? word : `${line} ${word}`;
      if (line !== '' && widthOf(longer, size) > width) {
        lines.push(line);
        line = word;
      } else {
        line = longer;
      }
    }
    lines.push(line);
  }
  return lines;
}

export class MockText {
  constructor(
    private readonly page: PageBox,
    private readonly pages: MockBlock[][],
    private revision = 0,
  ) {}

  /** The blocks a mock file was saved with; `null` for any other bytes. */
  static read(bytes: Uint8Array | undefined, page: PageBox): MockText | null {
    const text = bytes ? new TextDecoder().decode(bytes) : '';
    const at = text.indexOf(MARK);
    if (at < 0) return null;
    const [first = '', json = ''] = text.slice(at + MARK.length).split('\n');
    try {
      const pages = JSON.parse(json.slice(2)) as MockBlock[][];
      if (!Array.isArray(pages) || pages.flat().length > MAX_BLOCKS) return null;
      return new MockText(page, pages, Number(first.replace('r', '')) || 0);
    } catch {
      return null;
    }
  }

  save(): Uint8Array {
    return new TextEncoder().encode(`%PDF-1.7\n${MARK}r${this.revision}\n% ${JSON.stringify(this.pages)}\n%%EOF\n`);
  }

  paragraphs(page: number): ParagraphInfo[] {
    return this.blocks(page).map((block, index) => ({
      index,
      text: block.text,
      x: block.x,
      y: block.y,
      width: block.width,
      height: block.height,
      direction: block.direction,
      alignment: block.alignment,
      font_size: block.size,
      line_count: block.lines,
      movable: block.movable,
      added: block.added,
      run: block.run,
      free: () => undefined,
    }));
  }

  addedLines(page: number): TextLine[] {
    return this.blocks(page)
      .filter((block) => block.added)
      .map(({ text, x, y, width, height, direction }) => ({ text, x, y, width, height, direction, free: () => undefined }));
  }

  /** A bar for each letter of the page, `[x, y, width, height]` in points. */
  ink(page: number): [number, number, number, number][] {
    return this.blocks(page).flatMap((block) => {
      if (!block.movable) return [];
      const step = block.height / Math.max(1, block.lines);
      return wrap(block.text, block.size, block.width).flatMap((line, row) =>
        [...line].flatMap((letter, n): [number, number, number, number][] => {
          if (letter === ' ') return [];
          const along = n * block.size * LETTER;
          const width = block.size * LETTER * 0.7;
          const x = block.direction === 'rtl' ? block.x + block.width - along - width : block.x + along;
          return [[x, block.y + row * step + block.size * 0.3, width, block.size * 0.7]];
        }),
      );
    });
  }

  /** One `text.*` operation; `null` for an operation that is not one of them. */
  call(op: string, json: string, blobs: unknown[]): object | null {
    const args = JSON.parse(json) as Record<string, unknown>;
    const font = blobs[0] instanceof Uint8Array ? blobs[0] : new Uint8Array(0);
    switch (op) {
      case 'text.add':
        return this.add(args as unknown as Parameters<MockText['add']>[0], font);
      case 'text.move':
        return this.move(args as unknown as Parameters<MockText['move']>[0]);
      case 'text.delete':
        this.take(args as unknown as { page: number; para: number });
        return {};
      case 'text.scale':
        return this.scale(args as unknown as Parameters<MockText['scale']>[0]);
      case 'text.replace':
        return this.replace(args as unknown as Parameters<MockText['replace']>[0], font);
      case 'text.room':
        return this.room(args as unknown as { page: number; para: number });
      case 'text.numbers':
        return { numbers: [] };
      default:
        return null;
    }
  }

  add(
    { page, x, y, size, text, width: run }: { page: number; x: number; y: number; size: number; text: string; width?: number },
    font: Uint8Array,
  ): { para: number } {
    if (text.trim().length === 0) throw mockError('E_EDIT', 'there is no text to add');
    if (!(size > 0)) throw mockError('E_EDIT', `font size ${size} is not usable`);
    if (font.byteLength === 0) throw mockError('E_RENDER', 'no font supplied');
    const lines = wrap(text, size, run ?? Infinity);
    const width = Math.max(...lines.map((line) => widthOf(line, size)));
    const height = lines.length * size * LINE;
    const direction = isRtl(text) ? 'rtl' : 'ltr';
    // `x` is where the lines start, so Arabic ones run to the left of it.
    const left = direction === 'rtl' ? x - width : x;
    return this.put(page, {
      text, x: left, y, width, height, direction, alignment: 'start', size, lines: lines.length, added: true, movable: true, run: run ?? null,
    });
  }

  move({ page, para, by }: { page: number; para: number; by: [number, number] }): { para: number } {
    const block = this.at(page, para);
    if (!block.movable) throw mockError('E_PICTURE', 'these words are part of a picture');
    const moved = { ...block, x: block.x + by[0], y: block.y + by[1], added: true };
    if (moved.x + moved.width <= 0 || moved.y + moved.height <= 0 || moved.x >= this.page.width || moved.y >= this.page.height) {
      throw mockError('E_EDIT', 'that would take the text off the page');
    }
    this.take({ page, para });
    return this.put(page, moved);
  }

  scale({ page, para, factor }: { page: number; para: number; factor: number }): { para: number; fontSize: number } {
    const block = this.at(page, para);
    if (!(factor >= 0.2 && factor <= 5)) throw mockError('E_EDIT', `cannot scale by ${factor}`);
    const width = block.width * factor;
    const x = block.direction === 'rtl' ? block.x + block.width - width : block.x;
    this.take({ page, para });
    const run = block.run === null ? null : block.run * factor;
    const { para: now } = this.put(page, { ...block, x, width, height: block.height * factor, size: block.size * factor, run, added: true });
    return { para: now, fontSize: block.size * factor };
  }

  replace(
    { page, para, text, by, width }: { page: number; para: number; text: string; by?: [number, number]; width?: number },
    font: Uint8Array,
  ): { para: number; linesDrawn: number; fontSubstituted: boolean; shrunk: boolean; overflowed: boolean; fontSize: number } {
    const block = this.at(page, para);
    // No font asks for the paragraph's own, which draws only the words it already has.
    if (font.byteLength === 0 && text !== block.text) throw mockError('E_OWN_FONT', "the paragraph's own font cannot draw this text");
    if (by && !block.movable) throw mockError('E_PICTURE', 'these words are part of a picture');
    const keptTo = width ?? block.run;
    const run = keptTo ?? this.room({ page, para }).width;
    const lines = wrap(text, block.size, run);
    const wide = Math.max(...lines.map((line) => widthOf(line, block.size)), 1);
    const start = block.direction === 'rtl' ? block.x + block.width - wide : block.x;
    this.take({ page, para });
    const { para: now } = this.put(page, {
      ...block,
      text,
      x: start + (by?.[0] ?? 0),
      y: block.y + (by?.[1] ?? 0),
      width: wide,
      height: Math.max(1, lines.length) * (block.height / Math.max(1, block.lines)),
      lines: Math.max(1, lines.length),
      // A line that has used up its room is kept to it from then on.
      run: keptTo ?? (lines.length > text.split('\n').length ? run : null),
      added: true,
    });
    const linesDrawn = text.length === 0 ? 0 : lines.length;
    return { para: now, linesDrawn, fontSubstituted: font.byteLength > 0, shrunk: false, overflowed: false, fontSize: block.size };
  }

  /** To the page's margin, or the next block down or beside it. */
  room({ page, para }: { page: number; para: number }): { width: number; height: number; runsAsSet: boolean } {
    const block = this.at(page, para);
    const others = this.blocks(page).filter((other) => other !== block);
    const level = others.filter((other) => other.y < block.y + block.height && other.y + other.height > block.y);
    const under = others.filter((other) => other.y >= block.y + block.height && other.x < block.x + block.width && other.x + other.width > block.x);
    const right = block.x + block.width;
    const width =
      block.direction === 'rtl'
        ? right - Math.max(Math.min(MARGIN, block.x), ...level.filter((other) => other.x + other.width <= block.x).map((other) => other.x + other.width))
        : Math.min(Math.max(this.page.width - MARGIN, right), ...level.filter((other) => other.x >= right).map((other) => other.x)) - block.x;
    const bottom = Math.min(Math.max(this.page.height - MARGIN, block.y + block.height), ...under.map((other) => other.y));
    return { width, height: bottom - block.y, runsAsSet: false };
  }

  private blocks(page: number): MockBlock[] {
    return this.pages[page] ?? [];
  }

  private at(page: number, para: number): MockBlock {
    const block = this.blocks(page)[para];
    if (!block) throw mockError('E_NOT_FOUND', `paragraph ${para} is not on page ${page}`);
    return block;
  }

  /** Takes a block off its page. */
  private take({ page, para }: { page: number; para: number }): void {
    this.at(page, para);
    this.pages[page]?.splice(para, 1);
    this.revision += 1;
  }

  /** Puts a block on its page in reading order, as the core lists them, and says where in the list it went. */
  private put(page: number, block: MockBlock): { para: number } {
    const blocks = this.blocks(page);
    blocks.push(block);
    blocks.sort((a, b) => a.y - b.y || a.x - b.x);
    this.revision += 1;
    return { para: blocks.indexOf(block) };
  }
}
