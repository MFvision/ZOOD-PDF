import { createPdf, DEFAULT_CREATE_OPTIONS } from '../create/createPdf';
import type { CreateEnvironment, CreateFile } from '../create/createPdf';
import { wholeInOne } from './plan';

/**
 * One PDF of `pictures`, a page each. The pictures are put away once it is
 * made, so one that is not in it, or not whole, stops the merge instead:
 * nothing is written, and they stay where they are.
 */
export async function pdfOfPictures(pictures: readonly CreateFile[], env: CreateEnvironment): Promise<ArrayBuffer> {
  const { bytes, report } = await createPdf(pictures, DEFAULT_CREATE_OPTIONS, env);
  if (!wholeInOne(report) || report.cutShort.length > 0) throw new Error('E_SORT: a picture could not be read whole');
  return bytes;
}
