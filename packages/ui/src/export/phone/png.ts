/**
 * `../png` on the iPhone: the system writes the pictures. The app's JavaScript
 * runs without a compiler there, and packing a page's two million dots in it
 * took four fifths of a conversion's time (57 s of a 32-page file's 68).
 */
declare const hostPng: (width: number, height: number, rgba: Uint8Array, dpi: number) => ArrayBuffer | null;

export function encodePng(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray, dpi = 72): Uint8Array<ArrayBuffer> {
  const view = new Uint8Array(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength);
  const png = hostPng(width, height, view, dpi);
  if (!png) throw new Error('E_PNG: the page could not be written as a picture');
  return new Uint8Array(png);
}

/** Page pictures are not made here: the app has its own way (`Exporter.images`). */
export function zipImages(): never {
  throw new Error('E_PHONE: no page pictures here');
}
