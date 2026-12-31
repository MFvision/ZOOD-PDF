import { createPdf, DEFAULT_CREATE_OPTIONS } from '../create/createPdf';
import type { CreateEnvironment, CreateFile } from '../create/createPdf';

/** One PDF of `pictures`, a page each. */
export async function pdfOfPictures(pictures: readonly CreateFile[], env: CreateEnvironment): Promise<ArrayBuffer> {
  return (await createPdf(pictures, DEFAULT_CREATE_OPTIONS, env)).bytes;
}
