/**
 * Changes to the file still under way. A save waits for them: clicking Save
 * while an Arabic edit was still finding its font saved the file without it.
 */
export function changesUnderWay() {
  const all = new Set<Promise<unknown>>();
  /** Ends when the last change asked for in turn has. */
  let last: Promise<void> = Promise.resolve();
  const track = <T>(change: Promise<T>): Promise<T> => {
    all.add(change);
    void change.finally(() => all.delete(change)).catch(() => undefined);
    return change;
  };
  return {
    track,
    /**
     * Makes `change` when every one asked for in turn before it has ended,
     * and counts it from now. Each change keeps the file as it was for Undo:
     * two at once could keep the same one, and a key pressed twice, a block
     * dropped and Undo in the same breath, were refused or lost while the
     * first was still being made. Asked for in turn, each is made, in the
     * order the person asked.
     */
    inTurn<T>(change: () => Promise<T>): Promise<T> {
      const mine = last.then(change);
      // However it ends, the next has its turn; whoever asked hears how it ended.
      const ended = () => {};
      last = mine.then(ended, ended);
      return track(mine);
    },
    /** Whether none is under way. */
    idle: (): boolean => all.size === 0,
    /** Resolves once every change started so far has finished, failed ones too. */
    async settled(): Promise<void> {
      await Promise.allSettled([...all]);
    },
    /**
     * The same, within a bound: false when a change is still under way after
     * `limitMs`. For whoever must answer the person in the end: a change can
     * be held up for as long as the network likes (an edit fetching its
     * font), and Save would wait for it without a word. (Seen in the code,
     * 2026-12-21; not seen to happen.)
     */
    async settledWithin(limitMs: number): Promise<boolean> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(0, limitMs));
      });
      try {
        return await Promise.race([Promise.allSettled([...all]).then(() => true), late]);
      } finally {
        clearTimeout(timer);
      }
    },
    /**
     * The document these changes were for has left the screen: nothing waits
     * for them from here on. What they make is dropped where they end, and
     * one that never ends must not keep the next document's tools closed.
     */
    forget(): void {
      all.clear();
      last = Promise.resolve();
    },
  };
}
