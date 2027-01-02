/**
 * Saves of one document, one after the other.
 *
 * Save pressed twice quickly (a double-click on its button, which is how many
 * people press everything) started two Saves that knew nothing of each other:
 * the "where to save" window came twice, one after the other, and the file was
 * written twice (the installed Windows app, 2027-01-02). The second press now
 * waits for the first to end and is told what that one wrote: if the file is
 * still that one, both presses have the same answer and nothing is asked
 * again. A change made between the two presses is another file, which the
 * second press writes.
 *
 * A Save that has ended is over: a press after it is a Save of its own, and in
 * a browser another copy of the file.
 */
export interface SaveTurn {
  /**
   * What the Save before this one took to write, by its number
   * (`DocTruth.generation`). `null` when none was under way at the press, or it
   * could take nothing.
   */
  before: { generation: number; saved: boolean } | null;
  /** This Save deals with the file of `generation`. Said before `before` is looked at: a third press asks the second. */
  took(generation: number): void;
}

export type SaveTurns = (key: string, save: (turn: SaveTurn) => Promise<boolean>) => Promise<boolean>;

interface Going {
  generation: number | null;
  answer: Promise<boolean>;
}

/** `key` names what is saved and where to: only Saves of the same one wait for each other. */
export function createSaveTurns(): SaveTurns {
  const going = new Map<string, Going>();
  return async (key, save) => {
    let before: SaveTurn['before'] = null;
    for (let last = going.get(key); last; last = going.get(key)) {
      // One that failed has said so itself: here it only means "not saved".
      const saved = await last.answer.catch(() => false);
      before = last.generation === null ? null : { generation: last.generation, saved };
    }
    const mine: Going = { generation: null, answer: Promise.resolve(false) };
    going.set(key, mine);
    mine.answer = (async () => {
      try {
        return await save({
          before,
          took: (generation) => {
            mine.generation = generation;
          },
        });
      } finally {
        going.delete(key);
      }
    })();
    return mine.answer;
  };
}
