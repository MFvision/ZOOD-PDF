import { useCallback, useMemo } from 'react';
import type { RemoteDocument } from '../core/client';
import type { TKey } from '../i18n/messages';
import { useAppDispatch, useServices } from '../state/AppContext';
import type { LinkTo, PageImage, PageLink } from './editPdf';
import type { ChosenAround } from './editStack';
import type { Clip, Matrix } from './matrix';

/** What goes with a change besides its operation. */
interface ChangeOptions<T> {
  blobs?: ArrayBuffer[];
  /** What to say when it could not be made. */
  failed?: (error: unknown) => TKey;
  /** The block of text it was made to, for the tools beside it and for Undo. */
  chosen?: (result: T) => ChosenAround;
}

/**
 * What a change says to the core: known when it is asked for, or worked out
 * from the document when its turn comes, because the changes made before it
 * can have given a block of text another number. `null`: there is nothing
 * left to change, and nothing is made.
 */
type ChangeArgs = object | ((doc: RemoteDocument) => Promise<object | null>);

/**
 * Edit PDF's changes, each one call to the core on the open document. The
 * file as it was is kept first, so the change goes on the undo stack with
 * the text edits (`rememberFileChange`) and Undo puts it back byte for byte.
 * A change bumps the page's revision, so the page is drawn again and its
 * pictures and links listed again, and the file counts as edited until it
 * is saved. A failure says so and changes nothing.
 *
 * A change is for the document it was asked on. Its tab closed or left while
 * the core worked, what it made is dropped: remembered, it went on the undo
 * stack of the document that had taken its place, whose Undo then put the
 * other file's bytes in that tab.
 */
export function useEngineChange() {
  const { rememberFileChange, stillOpen, changeInTurn } = useServices();
  const dispatch = useAppDispatch();

  const changeNow = useCallback(
    async <T,>(doc: RemoteDocument, page: number, op: string, args: ChangeArgs, options: ChangeOptions<T>): Promise<T | null> => {
      dispatch({ type: 'EDIT_BUSY', busy: true });
      try {
        const asked = typeof args === 'function' ? await args(doc) : args;
        if (!asked) {
          if (stillOpen(doc)) dispatch({ type: 'EDIT_BUSY', busy: false });
          return null;
        }
        const before = await doc.save();
        const { result } = await doc.call<T>(op, { page, ...asked }, options.blobs ?? []);
        if (!stillOpen(doc)) return null;
        rememberFileChange(page, before, options.chosen?.(result));
        return result;
      } catch (error) {
        if (!stillOpen(doc)) return null;
        dispatch({ type: 'EDIT_BUSY', busy: false });
        dispatch({ type: 'DOCUMENT_FAILED', error: options.failed?.(error) ?? 'editPdf.failed' });
        return null;
      }
    },
    [dispatch, rememberFileChange, stillOpen],
  );
  // Part of the file from the moment it is asked for, as a text edit is:
  // Save, a tab being left and the hand-over to the view wait for it. A
  // picture moved and Edit closed before the core had answered would be a
  // change the view was never given (`AppContext.tsx`, the hand-over).
  return useCallback(
    <T,>(page: number, op: string, args: ChangeArgs, options: ChangeOptions<T> = {}): Promise<T | null> =>
      changeInTurn((doc) => changeNow<T>(doc, page, op, args, options)),
    [changeInTurn, changeNow],
  );
}

/** The changes to pictures and links, and the lists of them. */
export function useEditPdfActions() {
  const { document } = useServices();
  const change = useEngineChange();

  const read = useCallback(
    async <T,>(op: string, page: number): Promise<T | null> => {
      if (!document) return null;
      try {
        return (await document.call<T>(op, { page })).result;
      } catch {
        return null;
      }
    },
    [document],
  );

  return useMemo(
    () => ({
      listImages: async (page: number) => (await read<{ images: PageImage[] }>('images.list', page))?.images ?? null,
      listLinks: async (page: number) => (await read<{ links: PageLink[] }>('links.list', page))?.links ?? null,
      addImage: (page: number, matrix: Matrix, bytes: ArrayBuffer) => change<{ id: string }>(page, 'images.add', { matrix }, { blobs: [bytes.slice(0)] }),
      transformImage: (page: number, id: string, matrix: Matrix, clip?: Clip) =>
        change<{ images: PageImage[] }>(page, 'images.transform', { id, matrix, clip }),
      replaceImage: (page: number, id: string, bytes: ArrayBuffer) => change<{ images: PageImage[] }>(page, 'images.replace', { id }, { blobs: [bytes.slice(0)] }),
      deleteImage: (page: number, id: string) => change<{ images: PageImage[] }>(page, 'images.delete', { id }),
      addLink: (page: number, rect: PageLink['rect'], to: LinkTo) => change<{ links: PageLink[]; id: string }>(page, 'links.add', { rect, to }),
      updateLink: (page: number, id: string, rect?: PageLink['rect'], to?: LinkTo) => change<{ links: PageLink[] }>(page, 'links.update', { id, rect, to }),
      removeLink: (page: number, id: string) => change<{ links: PageLink[] }>(page, 'links.remove', { id }),
    }),
    [change, read],
  );
}
