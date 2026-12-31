import type { Extent } from './blockGeometry';
import type { ParagraphBox } from './geometry';
import { inkAlone, inkOf, ownInk, paperOf, paperOver, pieceOf } from './pageInk';
import type { Colour, PixelBox, WordsAt } from './pageInk';

/** The words of a block as the page shows them: what is carried when the block is. */
export interface BlockPicture {
  /** Their ink alone, clear where the paper was. */
  words: HTMLCanvasElement;
  /** Paper in the shape of their ink: over the page, it is as if they had never been there. */
  cover: HTMLCanvasElement;
  /** Where both lie on the page, in points: the block, and as far round it as a letter's tail goes. */
  box: ParagraphBox;
  /** The colour of the paper round the words. */
  paper: string;
  /** The colour of the words: black where there are none to tell by. */
  ink: string;
}

/** A block of text on the page: its box, and the size of its letters, in points. */
type Words = ParagraphBox & { fontSize: number };

/**
 * How far the ink of a line can be from its box, in sizes of its letters: the
 * tails and dots of a Naskh hang half a size under it, and a Nastaliq starts
 * its words a whole size above.
 */
const REACH = { up: 1, down: 0.7, across: 0.3 };
/** From the edges of a line's box to the bodies of its letters, in their sizes: its top is above them, and its foot under the line they stand on. */
const HEAD = 0.25;
const FOOT = 0.2;
/** And in px: small letters are drawn a little larger than they are. */
const LEAST_REACH_PX = 2;
/** A block larger than this many pixels (a whole page of text at a high zoom) is carried as a softer picture, so taking it up is still at once. */
const MAX_PICTURE_PIXELS = 1_500_000;

/**
 * Takes the picture of `block` from the page's own canvas, so that what is
 * carried is what was there: the same letters in the same font at the same
 * sharpness, whatever drew them. `others` are the page's other blocks, whose
 * words are not to come along. `null` when the page has not been drawn.
 */
export function pictureOf(page: HTMLCanvasElement, block: Words, others: readonly Words[], sheet: Extent, scale: number): BlockPicture | null {
  const reach = (sizes: number) => Math.max(LEAST_REACH_PX, sizes * block.fontSize * scale);
  const piece = pieceOf(
    { x: block.x * scale, y: block.y * scale, width: block.width * scale, height: block.height * scale },
    page,
    { width: sheet.width * scale, height: sheet.height * scale },
    { up: reach(REACH.up), down: reach(REACH.down), across: reach(REACH.across) },
  );
  if (!piece) return null;
  const { from, at } = piece;
  const less = Math.min(1, Math.sqrt(MAX_PICTURE_PIXELS / (from.width * from.height)));
  const words = document.createElement('canvas');
  words.width = Math.max(1, Math.floor(from.width * less));
  words.height = Math.max(1, Math.floor(from.height * less));
  const pen = words.getContext('2d', { willReadFrequently: true });
  if (!pen) return null;
  pen.drawImage(page, from.x, from.y, from.width, from.height, 0, 0, words.width, words.height);
  const pixels = pen.getImageData(0, 0, words.width, words.height);
  // A page is drawn on white: clear still, it has not been drawn at all.
  if (pixels.data[3] === 0) return null;

  /** The piece's pixels per point. */
  const per = (words.width / at.width) * scale;
  const inPiece = (box: ParagraphBox, round = 0): PixelBox => ({
    x0: Math.floor((box.x - at.x / scale) * per - round),
    y0: Math.floor((box.y - at.y / scale) * per - round),
    x1: Math.ceil((box.x + box.width - at.x / scale) * per + round),
    y1: Math.ceil((box.y + box.height - at.y / scale) * per + round),
  });
  const wordsAt = (one: Words): WordsAt => ({
    box: inPiece(one, (LEAST_REACH_PX / scale) * per),
    letters: inPiece({ ...one, y: one.y + one.fontSize * HEAD, height: one.height - one.fontSize * (HEAD + FOOT) }),
  });
  const mine = wordsAt(block);
  const paper = paperOf(pixels, mine.box);
  const own = ownInk(pixels, paper, mine, others.map(wordsAt), block.fontSize * per);
  const ink = inkOf(pixels, paper, own) ?? BLACK;
  inkAlone(pixels, paper, own);
  pen.putImageData(pixels, 0, 0);

  const cover = document.createElement('canvas');
  cover.width = words.width;
  cover.height = words.height;
  paperOver(pixels, paper, own);
  cover.getContext('2d')?.putImageData(pixels, 0, 0);
  return {
    words,
    cover,
    box: { x: at.x / scale, y: at.y / scale, width: at.width / scale, height: at.height / scale },
    paper: css(paper),
    ink: css(ink),
  };
}

const BLACK: Colour = [0, 0, 0];
const css = (colour: Colour) => `rgb(${colour.join(' ')})`;
