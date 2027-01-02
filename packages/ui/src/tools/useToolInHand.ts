import { useEffect, useState } from 'react';
import { watchToolInHand } from '../embed/markKeys';
import { useServices } from '../state/AppContext';

/** The tool that waits for a click or a drag on the page, by EmbedPDF's own name for it (`hand` in `tools.ts`), or null. */
export function useToolInHand(): string | null {
  const { embedRegistry } = useServices();
  const [inHand, setInHand] = useState<string | null>(null);
  useEffect(() => {
    if (!embedRegistry) return;
    return watchToolInHand(embedRegistry, setInHand);
  }, [embedRegistry]);
  return inHand;
}
