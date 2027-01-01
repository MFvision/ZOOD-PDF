/**
 * A new file made from one that asks for a password opens without it: the
 * engine writes it from scratch, and the password is not ours to put on it.
 * That was done in silence (row L10 of the bug list, 2026-12-31), and whoever
 * sends on three pages of a protected contract has to know that anyone can
 * open them. So each place that makes such a file says it, in a banner that
 * stays until it is closed (`shell/OpenCopyNotice.tsx`): a toast is gone in
 * three seconds. The batch and the quick window say it beside the file
 * (`withoutPassword` in `batch/run.ts`), and `batch/protectedCopies.test.ts`
 * fails a step that forgets.
 *
 * A file protected by its owner's password alone opens for everybody already.
 * Nothing is said of it.
 */
export interface OpenCopy {
  /** Pages or words taken out into a new file, whole files joined into one, or pages put into another file. */
  made: 'taken' | 'combined' | 'inserted';
  /** The files that ask for a password, each once. */
  names: readonly string[];
  /** `inserted`: the file the pages went into. */
  into?: string;
}

/** Whether `doc`, which was opened with `password`, is a file that asks for one. */
export function asksForPassword(doc: { info: { encrypted: boolean } } | null, password: string | undefined): boolean {
  return doc !== null && doc.info.encrypted && password !== undefined && password !== '';
}
