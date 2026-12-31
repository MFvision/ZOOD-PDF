import { inkAlone, paperOf, pieceOf } from './blockGeometry';
import type { Extent } from './blockGeometry';
import type { ParagraphBox } from './geometry';

/** The words of a block as the page shows them: what is carried when the block is. */
export interface BlockPicture {
  /** The ink alone, clear where the paper was. */
  canvas: HTMLCanvasElement;
  /** Where it lies on the page, in points: the block and a little round it. */
  box: ParagraphBox;
  /** The colour of the paper round the words, to cover the place they were taken from. */
  paper: string;
}

/** Round the block, in px: a letter's tail or a mark can reach past the box. */
const PAD_PX = 2;
/** A block larger than this many pixels (a whole page of text at a high zoom) is carried as a softer picture, so taking it up is still at once. */
const MAX_PICTURE_PIXELS = 4_000_000;

/**
 * Takes the picture of `block` from the page's own canvas, so that what is
 * carried is what was there: the same letters in the same font at the same
 * sharpness, whatever drew them. `null` when the page has nothing drawn there.
 */
export function pictureOf(page: HTMLCanvasElement, block: ParagraphBox, sheet: Extent, scale: number): BlockPicture | null {
  const inPx = (box: ParagraphBox): ParagraphBox => ({ x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale });
  const piece = pieceOf(inPx(block), page, { width: sheet.width * scale, height: sheet.height * scale }, PAD_PX);
  if (!piece) return null;
  const { from, at } = piece;
  const less = Math.min(1, Math.sqrt(MAX_PICTURE_PIXELS / (from.width * from.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(from.width * less));
  canvas.height = Math.max(1, Math.floor(from.height * less));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(page, from.x, from.y, from.width, from.height, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const paper = paperOf(pixels.data, canvas.width, canvas.height);
  inkAlone(pixels.data, paper);
  context.putImageData(pixels, 0, 0);
  return {
    canvas,
    box: { x: at.x / scale, y: at.y / scale, width: at.width / scale, height: at.height / scale },
    paper: `rgb(${paper.join(' ')})`,
  };
}
