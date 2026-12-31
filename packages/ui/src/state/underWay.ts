/**
 * Changes to the file still under way. A save waits for them: clicking Save
 * while an Arabic edit was still finding its font saved the file without it.
 */
export function changesUnderWay() {
  const all = new Set<Promise<unknown>>();
  return {
    track<T>(change: Promise<T>): Promise<T> {
      all.add(change);
      void change.finally(() => all.delete(change)).catch(() => undefined);
      return change;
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
    },
  };
}
