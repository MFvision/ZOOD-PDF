import { useCallback, useEffect, useRef, useState } from 'react';
import { onlyLogged } from '../core/failures';
import { onAndroidFiles } from '../core/host-android';
import { namedLikePdf } from '../state/pdfFile';
import { useServices } from '../state/AppContext';

/** More than anyone reads in a day; keeps the list from growing for ever. */
const MAX_ARRIVALS = 60;

export interface Arrival {
  name: string;
  size: number;
}

/**
 * Files opened with or shared to ZOOD PDF on Android, as they arrive. A PDF
 * opens as a document, and several each open in a tab of their own: they used
 * to go to Combine, which is a guess at what the person wants with them.
 * Pictures and Office files, and files shared while a tool is collecting
 * files, go where a drop would put them.
 *
 * Answers whether the document in front is one of them, not put away yet: the
 * quick options are shown over it (`QuickOptionsBar`).
 */
export function useArrivals(): { arrived: Arrival | null; putAway: () => void } {
  const services = useServices();
  const [list, setList] = useState<Arrival[]>([]);
  const now = useRef(services);
  useEffect(() => {
    now.current = services;
  });
  const queue = useRef<Promise<void>>(Promise.resolve());

  const take = useCallback((files: File[]) => {
    if (files.length === 0) return;
    if (now.current.dropClaimed || !files.every(namedLikePdf)) {
      now.current.dropFiles(files, 'open');
      return;
    }
    // One at a time: each waits for the one before it to have its tab.
    queue.current = queue.current.then(async () => {
      for (const [index, file] of files.entries()) {
        const arrival = { name: file.name, size: file.size };
        setList((was) => [arrival, ...was.filter((one) => !same(one, arrival))].slice(0, MAX_ARRIVALS));
        // As a file asked for by name: a full row of tabs does not turn it away.
        // A file that cannot be read is said by `openFile` itself, and the
        // next one, which still opens, must not take those words away.
        await now.current.openFiles([file], { outside: true, keepError: index > 0 }).catch(onlyLogged('opening a shared file'));
      }
    });
  }, []);
  useEffect(() => onAndroidFiles(take), [take]);

  // By the file its tab was opened from, so a file that waits for its
  // password has its options once it is open.
  const tab = services.tabs.find((one) => one.key === services.activeTab);
  const arrived = tab ? (list.find((one) => same(one, tab)) ?? null) : null;
  const putAway = useCallback(() => {
    if (arrived) setList((was) => was.filter((one) => one !== arrived));
  }, [arrived]);
  return { arrived, putAway };
}

const same = (a: Arrival, b: Arrival) => a.name === b.name && a.size === b.size;
