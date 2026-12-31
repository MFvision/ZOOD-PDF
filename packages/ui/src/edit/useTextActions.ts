import { useMemo } from 'react';
import type { ParagraphData } from '../core/types';
import { useServices } from '../state/AppContext';
import { nextSize } from './blockGeometry';
import type { Shift } from './blockGeometry';
import type { BlockRef } from './editStack';
import { numberIn } from './lift';
import type { Lift } from './lift';
import { textFailure } from './textBlocks';
import type { TextPlaced } from './textBlocks';
import { useEngineChange } from './useEditPdfActions';

/** The block a change is for, asked when its turn comes; `null` when there is nothing left to do. */
type Which = () => Lift | null;

/**
 * What is done to a block of text on `page` as it is, without its words
 * changing: moved, made larger or smaller, taken away. Each is one step for
 * Undo. Each answers with the page's counter that has it, or `null` when it
 * was not made; the person has been told by then.
 */
export function useTextActions(page: number) {
  const change = useEngineChange();
  const { pageRevision } = useServices();

  return useMemo(() => {
    const make = async (op: string, which: Which, args: (block: ParagraphData) => object | null): Promise<number | null> => {
      let before: BlockRef | null = null;
      const result = await change<Partial<TextPlaced>>(
        page,
        op,
        async (doc) => {
          const lift = which();
          if (!lift) return null;
          // A change made while this one waited can have given the block another number.
          const at = pageRevision(page);
          const list = at === lift.listedAt ? null : await doc.paragraphs(page);
          const number = numberIn(lift, list ?? [], at);
          const block = list ? list.find((one) => one.index === number) : lift.block;
          const more = block && args(block);
          if (!more) return null;
          before = { page, paragraphIndex: block.index };
          return { para: block.index, ...more };
        },
        {
          failed: (error) => textFailure(error, op),
          chosen: ({ para }) => ({ before, after: para === undefined ? null : { page, paragraphIndex: para } }),
        },
      );
      return result === null ? null : pageRevision(page);
    };
    return {
      move: (which: Which, by: Shift) => make('text.move', which, () => ({ by })),
      /** One size up or down from what it is by then, so that each press counts however fast they come. */
      resize: (which: Which, way: 1 | -1) =>
        make('text.scale', which, (block) => {
          const next = nextSize(block.fontSize, way);
          return next === null ? null : { factor: next / block.fontSize };
        }),
      remove: (which: Which) => make('text.delete', which, () => ({})),
    };
  }, [change, page, pageRevision]);
}
