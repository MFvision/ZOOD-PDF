import type { Extent, Shift } from '../edit/blockGeometry';
import type { ParagraphBox } from '../edit/geometry';
import { MAX_LETTERS } from '../edit/typeset';

/**
 * A text box on a page of the reading view (Comment › Text box, Fill & sign ›
 * Type on the page), worked out apart from the viewer and the screen: how the
 * file sets its letters, how large its box must be so that none is cut off,
 * and where it is on a page that is stored turned.
 *
 * The words are drawn three times: in the box they are typed in, on the page
 * by the viewer, and in the file. EmbedPDF's own way had them in three
 * places: typed in the middle of a box of 100 by 20 points, shown at one
 * height and saved at another. Everything here is about their being one.
 *
 * Lengths are points unless a name says otherwise; widths of letters are in
 * parts of their size, so that nothing has to be measured again when it changes.
 */

/** How the letters of a text box are set in the file, in parts of their size. */
export interface FileSetting {
  /** From the top of the box, inside its padding, down to the first baseline. */
  readonly rise: number;
  /** From one line to the next. */
  readonly leading: number;
  /** The space after a word counts when it is asked whether the word still fits on its line. */
  readonly trail: number;
  /** Between the box and the words, on every side; in points. */
  readonly pad: number;
}

/**
 * PDFium's twelve standard faces, by EmbedPDF's number for them
 * (`PdfStandardFont`), as EmbedPDF 2.15.1 writes them. Read from the drawing
 * instructions of a file it saved with one text box in each (2026-12-31).
 */
const STANDARD: readonly FileSetting[] = [
  { rise: 0.803, leading: 1.051, trail: 0.6, pad: 0 }, // Courier
  { rise: 0.811, leading: 1.059, trail: 0.6, pad: 0 }, // bold
  { rise: 0.811, leading: 1.059, trail: 0.6, pad: 0 }, // bold oblique
  { rise: 0.803, leading: 1.051, trail: 0.6, pad: 0 }, // oblique
  { rise: 0.945, leading: 1.169, trail: 0.278, pad: 0 }, // Helvetica
  { rise: 0.962, leading: 1.189, trail: 0.278, pad: 0 }, // bold
  { rise: 0.962, leading: 1.189, trail: 0.278, pad: 0 }, // bold oblique
  { rise: 0.951, leading: 1.175, trail: 0.278, pad: 0 }, // oblique
  { rise: 0.878, leading: 1.127, trail: 0.25, pad: 0 }, // Times
  { rise: 0.889, leading: 1.138, trail: 0.25, pad: 0 }, // bold
  { rise: 0.869, leading: 1.118, trail: 0.25, pad: 0 }, // bold italic
  { rise: 0.868, leading: 1.117, trail: 0.25, pad: 0 }, // italic
];
const HELVETICA = 4;

/** The core draws a box with Arabic in it again when the file is saved, all of it in Amiri (`warraq-pdf/src/appearance.rs`). */
const SHAPED: FileSetting = { rise: 1.124, leading: 1.758, trail: 0, pad: 2 };

/** The letters PDFium's standard faces do not have, as the core has them (`needs_shaping`). */
const NEEDS_SHAPING = /[\u0600-\u06ff\u0750-\u077f\u0870-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/;

export function needsShaping(text: string): boolean {
  return NEEDS_SHAPING.test(text);
}

export function settingOf(text: string, font: number): FileSetting {
  return needsShaping(text) ? SHAPED : (STANDARD[font] ?? STANDARD[HELVETICA]!);
}

/** How wide words are, in parts of their size. */
export type WidthOf = (text: string) => number;

/* ----------------------------------------------------------------- lines */

export interface Line {
  text: string;
  /** Its paragraph goes on with the next line: the words had no more room. */
  goesOn: boolean;
}

/**
 * The lines `text` makes where they may be `most` wide (`null`: as wide as
 * they like). They break at spaces, as the file's drawing does, and in the
 * middle of a word only when it alone is longer than a line and the face is
 * PDFium's (`splits`): the core makes the box wider instead.
 */
export function linesOf(text: string, widthOf: WidthOf, most: number | null, splits: boolean): Line[] {
  const paragraphs = text.slice(0, MAX_LETTERS).split('\n');
  if (most === null || !(most > 0)) return paragraphs.map((line) => ({ text: line, goesOn: false }));
  const space = widthOf(' ');
  const lines: Line[] = [];
  for (const paragraph of paragraphs) {
    let line = '';
    let wide = 0;
    paragraph.split(' ').forEach((word, index) => {
      const own = widthOf(word);
      if (index > 0) {
        if (wide + space + own <= most) {
          line += ` ${word}`;
          wide += space + own;
          return;
        }
        lines.push({ text: line, goesOn: true });
      }
      line = '';
      wide = 0;
      if (!splits || own <= most) {
        line = word;
        wide = own;
        return;
      }
      for (const letter of word) {
        const next = widthOf(letter);
        if (line !== '' && wide + next > most) {
          lines.push({ text: line, goesOn: true });
          line = '';
          wide = 0;
        }
        line += letter;
        wide += next;
      }
    });
    lines.push({ text: line, goesOn: false });
  }
  return lines;
}

/** A hair, in parts of the letters' size: what two ways of adding up the same letters can differ by. */
const HAIR = 0.02;

/**
 * How wide the box's inside is made so that the file breaks the lines where
 * the person saw them break: wide enough for each of them, and too narrow for
 * any to take in the first word of the next. As near to `most` as that leaves.
 */
function insideFor(lines: readonly Line[], widthOf: WidthOf, most: number, trail: number): number {
  let fits = 0;
  let takesMore = Infinity;
  lines.forEach((line, index) => {
    const wide = widthOf(line.text);
    fits = Math.max(fits, wide + (line.goesOn ? trail : 0));
    const next = line.goesOn ? lines[index + 1] : undefined;
    if (!next) return;
    const word = next.text.split(' ', 1)[0]!;
    const last = word === next.text && !next.goesOn;
    takesMore = Math.min(takesMore, wide + widthOf(' ') + widthOf(word) + (last ? 0 : trail));
  });
  const wanted = most + trail;
  return Math.max(fits + HAIR, Math.min(wanted, takesMore - HAIR));
}

/** Past the end of the longest line, and under the last, in points: a box as large as its words to the last decimal loses one. */
const NEAR = 1;

/**
 * The box `text` needs in letters of `size` points. `most`: how far its lines
 * may run, in points; `null` as far as they go.
 */
export function boxFor(text: string, size: number, setting: FileSetting, widthOf: WidthOf, most: number | null): Extent {
  const { leading, trail, pad } = setting;
  const lines = linesOf(text, widthOf, most === null ? null : most / size, pad === 0);
  const wraps = lines.some((line) => line.goesOn);
  const longest = lines.reduce((wide, line) => Math.max(wide, widthOf(line.text)), 0);
  const inside = wraps && most !== null ? insideFor(lines, widthOf, most / size, trail) * size : (longest + trail) * size + NEAR;
  return { width: inside + 2 * pad, height: lines.length * leading * size + 2 * pad + NEAR / 2 };
}

/** How far the lines of a box `width` wide may run: what `boxFor` made it from. */
export function roomIn(width: number, size: number, { trail, pad }: FileSetting): number {
  return Math.max(0, width - 2 * pad - trail * size);
}

/** What is asked about a text box to know whether its lines are kept to a width. */
export interface Boxed {
  text: string;
  size: number;
  /** Its box before it is turned. */
  box: ParagraphBox;
  /** Its lines stand at the side they start from. */
  atStart: boolean;
}

/**
 * How wide the lines of `mark` are kept, in points; `null` when nothing keeps
 * them, and a longer line runs on. Kept are lines that wrap in their box, and
 * ones that stand in its middle or at its end: they would move with it.
 */
export function keptIn(mark: Boxed, setting: FileSetting, widthOf: WidthOf): number | null {
  const room = roomIn(mark.box.width, mark.size, setting);
  if (!mark.atStart) return room;
  const wraps = linesOf(mark.text, widthOf, room / mark.size + HAIR, setting.pad === 0).some((line) => line.goesOn);
  return wraps ? room : null;
}

/* ------------------------------------------------------- where it stands */

/** From the middle of a small letter down to its baseline, in parts of the size: a click means the middle of what will stand there. */
const MIDDLE = 0.35;

/**
 * The top of a box `height` high whose first line stands with its middle at
 * `y`, kept on a page `page` high: it goes up as lines are added at its foot.
 */
export function topFor(y: number, size: number, { rise, pad }: FileSetting, height: number, page: number): number {
  return Math.max(0, Math.min(y + (MIDDLE - rise) * size - pad, page - height));
}

/** The side of its box a text stands at: 0 its left, 1 its right, 0.5 the middle. */
export type Side = 0 | 0.5 | 1;

/** Where the lines in `box` may be: inside its padding, less the space after a word, which is on the side they do not stand at. */
export function linesIn(box: ParagraphBox, size: number, setting: FileSetting, side: Side): { x: number; width: number } {
  return { x: box.x + setting.pad + side * Math.min(setting.trail * size, box.width), width: roomIn(box.width, size, setting) };
}

/** The words' own box inside `box`: what the line round a chosen text goes round. */
export function wordsIn(box: ParagraphBox, size: number, { trail, pad }: FileSetting, atStart: boolean, rtl: boolean): ParagraphBox {
  const off = atStart ? Math.min(trail * size, box.width / 2) : 0;
  return {
    x: box.x + pad + (rtl ? off : 0),
    y: box.y + pad,
    width: Math.max(0, box.width - 2 * pad - off),
    height: Math.max(0, box.height - 2 * pad),
  };
}

/* ------------------------------------------------------------ turned text */

interface Point {
  x: number;
  y: number;
}

const middleOf = (box: ParagraphBox): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const about = ({ x, y }: Point, { width, height }: Extent): ParagraphBox => ({ x: x - width / 2, y: y - height / 2, width, height });

/** No dust from the sums: a quarter turn of 12 is 12, and not 12.000000000000002. */
const clean = (value: number) => Math.round(value * 1e6) / 1e6 || 0;

function turned({ x, y }: Point, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  return { x: clean(x * Math.cos(angle) - y * Math.sin(angle)), y: clean(x * Math.sin(angle) + y * Math.cos(angle)) };
}

/** The upright box round `box` turned `degrees` clockwise about its middle. */
export function around(box: ParagraphBox, degrees: number): ParagraphBox {
  if (degrees % 360 === 0) return box;
  const [one, two] = [turned({ x: box.width, y: box.height }, degrees), turned({ x: box.width, y: -box.height }, degrees)];
  return about(middleOf(box), {
    width: Math.max(Math.abs(one.x), Math.abs(two.x)),
    height: Math.max(Math.abs(one.y), Math.abs(two.y)),
  });
}

/**
 * `box`, turned `degrees` about its middle, made `size` large with one corner
 * of its top where it was: the left one (`side` 0), the right one (1), or the
 * middle between them (0.5).
 */
export function resizedFrom(box: ParagraphBox, degrees: number, size: Extent, side: Side): ParagraphBox {
  const middle = middleOf(box);
  const was = turned({ x: (side - 0.5) * box.width, y: -box.height / 2 }, degrees);
  const now = turned({ x: (side - 0.5) * size.width, y: -size.height / 2 }, degrees);
  return about({ x: middle.x + was.x - now.x, y: middle.y + was.y - now.y }, size);
}

/** `box` with its words `by` times as large, their lines as they are, from where the words stand. */
export function scaledFrom(box: ParagraphBox, degrees: number, by: number, pad: number, side: Side): ParagraphBox {
  const grown = (length: number) => (length - 2 * pad) * by + 2 * pad;
  return resizedFrom(box, degrees, { width: grown(box.width), height: grown(box.height) }, side);
}

/** Whether all of `box` is on the page, to within half a point. */
export function isOn(page: Extent, box: ParagraphBox, degrees: number): boolean {
  const { x, y, width, height } = around(box, degrees);
  const slack = 0.5;
  return x >= -slack && y >= -slack && x + width <= page.width + slack && y + height <= page.height + slack;
}

/** `box` moved back onto the page, as little as that takes; from the start of the page where it is larger. */
export function movedOnto(box: ParagraphBox, degrees: number, page: Extent): ParagraphBox {
  const seen = around(box, degrees);
  const x = Math.max(0, Math.min(seen.x, page.width - seen.width));
  const y = Math.max(0, Math.min(seen.y, page.height - seen.height));
  return { ...box, x: box.x + x - seen.x, y: box.y + y - seen.y };
}

/* ------------------------------------------------- a page stored turned */

/**
 * A page can be stored on its side and shown turned (`/Rotate`, most scans),
 * and the view can turn it further. Marks are kept in the page's own points,
 * from its top left corner as stored; the person and the screen know only the
 * page as it is seen. `turns` is how many quarter turns clockwise lie between.
 */

/** A page `stored`, as large as it is seen. */
export function seenSize(stored: Extent, turns: number): Extent {
  return turns % 2 === 0 ? { width: stored.width, height: stored.height } : { width: stored.height, height: stored.width };
}

export function toSeen({ x, y }: Point, turns: number, stored: Extent): Point {
  switch (turns) {
    case 1:
      return { x: stored.height - y, y: x };
    case 2:
      return { x: stored.width - x, y: stored.height - y };
    case 3:
      return { x: y, y: stored.width - x };
    default:
      return { x, y };
  }
}

export function toStored({ x, y }: Point, turns: number, stored: Extent): Point {
  switch (turns) {
    case 1:
      return { x: y, y: stored.height - x };
    case 2:
      return { x: stored.width - x, y: stored.height - y };
    case 3:
      return { x: stored.width - y, y: x };
    default:
      return { x, y };
  }
}

/** A move over the page as it is seen, as the page as it is stored has it; and back. */
export function shiftToStored([dx, dy]: Shift, turns: number): Shift {
  const { x, y } = turned({ x: dx, y: dy }, -90 * turns);
  return [x, y];
}
export function shiftToSeen([dx, dy]: Shift, turns: number): Shift {
  const { x, y } = turned({ x: dx, y: dy }, 90 * turns);
  return [x, y];
}

/** The viewer's own way of saying a box. */
export interface EmbedRect {
  origin: Point;
  size: Extent;
}

export const rectOf = ({ x, y, width, height }: ParagraphBox): EmbedRect => ({ origin: { x, y }, size: { width, height } });
export const boxOf = ({ origin, size }: EmbedRect): ParagraphBox => ({ x: origin.x, y: origin.y, width: size.width, height: size.height });

/** Where a mark is, as the viewer keeps it. */
export interface StoredPlace {
  /** The upright box round it. */
  rect: EmbedRect;
  /** Degrees clockwise on the page as stored, and its box before it was turned; neither for one that is not. */
  rotation?: number;
  unrotatedRect?: EmbedRect;
}

/** Its box before it is turned, as the page is seen, and how it is turned there. */
export interface SeenPlace {
  box: ParagraphBox;
  angle: number;
}

const circle = (degrees: number) => ((degrees % 360) + 360) % 360;

export function seenPlace({ rect, rotation = 0, unrotatedRect }: StoredPlace, turns: number, stored: Extent): SeenPlace {
  const own = boxOf(rotation === 0 ? rect : (unrotatedRect ?? rect));
  return { box: about(toSeen(middleOf(own), turns, stored), own), angle: circle(rotation + 90 * turns) };
}

/** Always with all three, so that a change and its Undo leave nothing of the place it had before. */
export function storedPlace({ box, angle }: SeenPlace, turns: number, stored: Extent): Required<Pick<StoredPlace, 'rect'>> & StoredPlace {
  const own = about(toStored(middleOf(box), turns, stored), box);
  const rotation = circle(angle - 90 * turns);
  return rotation === 0
    ? { rect: rectOf(own), rotation: undefined, unrotatedRect: undefined }
    : { rect: rectOf(around(own, rotation)), rotation, unrotatedRect: rectOf(own) };
}
