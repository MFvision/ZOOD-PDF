import { useEffect, useState } from 'react';
import type { RemoteDocument } from '../core/client';
import type { ParagraphData } from '../core/types';
import type { NewTextPlace } from '../state/appReducer';

/** A page's blocks of text, and when they were read. */
export interface PageParagraphs {
  /** `null` until they have been read once. */
  list: readonly ParagraphData[] | null;
  /**
   * The page's edit counter they were read at. Behind the page's own, the
   * list is of the page as it was: a block's number in it may be another
   * block's by now.
   */
  at: number;
}

const NOT_READ: PageParagraphs = { list: null, at: -1 };

/**
 * Editable paragraph boxes of one page.
 *
 * `revision` is the page's edit counter: bumping it re-reads the boxes after a
 * commit, an undo or a redo, because reflowing a paragraph changes its height
 * and can move the ones below it.
 */
export function useParagraphs(document: RemoteDocument, index: number, revision: number): PageParagraphs {
  const [read, setRead] = useState<PageParagraphs & { of: RemoteDocument | null }>({ ...NOT_READ, of: null });

  useEffect(() => {
    let cancelled = false;
    document
      .paragraphs(index)
      .then((list) => {
        if (!cancelled) setRead({ list, at: revision, of: document });
      })
      .catch(() => {
        // A page the core cannot segment simply has nothing to edit.
        if (!cancelled) setRead({ list: [], at: revision, of: document });
      });
    return () => {
      cancelled = true;
    };
  }, [document, index, revision]);

  // Undo opens another copy of the file, and another tab another file: until
  // it has been read, the list is of the one before.
  return read.of === document ? read : { list: read.list, at: NOT_READ.at };
}

/** What a person is at on a page: the text chosen, the one open, and where new text is being typed. */
interface AtWork {
  chosen: number | null;
  editing: number | null;
  adding: NewTextPlace | null;
}

/** What Edit shows over a page: its blocks, and which of them is chosen and which is open. */
export interface ShownBlocks extends AtWork {
  list: readonly ParagraphData[];
  /** The page's edit counter they are of. */
  at: number;
}

/**
 * The blocks that go with the page as it is drawn on screen.
 *
 * A change bumps the page's counter; a moment later its blocks have been read
 * again, and a moment after that the page has been drawn again. Shown the
 * moment each is there, the boxes were beside their words, the old words came
 * back between the editor closing and the page being drawn, and a chosen
 * number pointed into a list it was not of. So the blocks are kept as they
 * were until the page and its list are both of the page as it is now, and
 * then everything changes at once.
 */
export function useShownBlocks(
  read: PageParagraphs,
  { revision, drawn, chosen, editing, adding }: AtWork & { revision: number; drawn: number },
): ShownBlocks | null {
  const [shown, setShown] = useState<ShownBlocks | null>(null);
  const { list, at } = read;
  // The first list is shown as soon as it is there: a page slow to draw can be edited meanwhile.
  if (list === null || at !== revision || (shown !== null && drawn !== revision)) return shown;
  if (shown && shown.list === list && shown.at === at && shown.chosen === chosen && shown.editing === editing && shown.adding === adding) return shown;
  const next = { list, at, chosen, editing, adding };
  setShown(next);
  return next;
}
