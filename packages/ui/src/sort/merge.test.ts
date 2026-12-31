import { describe, expect, it } from 'vitest';
import type { CreateEnvironment } from '../create/createPdf';
import { pdfOfPictures } from './merge';

const GIF = new TextEncoder().encode('GIF89a').buffer as ArrayBuffer;
const pictures = ['a.gif', 'b.gif'].map((name) => ({ name, bytes: GIF.slice(0) }));

/** The engine's answer to `create.images`, faked at its boundary. */
const answering = (result: { leftOut: number[]; cutShort: number[] }): CreateEnvironment => ({
  callStatic: async <T>() => ({ result: { pages: 2, ...result } as T, blobs: [new TextEncoder().encode('%PDF').buffer as ArrayBuffer] }),
  fonts: async () => [],
  decodePicture: async () => null,
});

describe('Sort with ZOOD, pictures into one PDF', () => {
  it('is only done when every picture is in it, whole: the pictures are put away after', async () => {
    expect((await pdfOfPictures(pictures, answering({ leftOut: [], cutShort: [] }))).byteLength).toBe(4);
    await expect(pdfOfPictures(pictures, answering({ leftOut: [1], cutShort: [] }))).rejects.toThrow(/E_SORT/);
    await expect(pdfOfPictures(pictures, answering({ leftOut: [], cutShort: [0] }))).rejects.toThrow(/E_SORT/);
  });
});
