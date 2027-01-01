import { useEffect, useSyncExternalStore } from 'react';
import { isTauriHost, onHostEvent } from '../core/host-tauri';
import { downloadNeuralVoice, neuralPacks } from './neural';
import type { NeuralPack } from './neural';
import { refreshVoices } from './readAloud';

/**
 * The natural voices' packs and their downloads, one state for every place
 * that shows them. Like the models' (`ai/device/downloads.ts`), it outlives
 * the screen the download was started from: Settings closed and opened again
 * used to show a bar standing at nothing until the end.
 */
interface Packs {
  packs: readonly NeuralPack[];
  /** The part of each pack that has come, 0 to 1. */
  share: Readonly<Record<string, number>>;
  /** The pack whose last download failed. */
  failed: string | null;
}

/** How often a download is asked after: one begun elsewhere does not say when it ends. */
const FOLLOW_EVERY_MS = 1000;

let now: Packs = { packs: [], share: {}, failed: null };
let following: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(change: Partial<Packs>): void {
  now = { ...now, ...change };
  for (const listener of listeners) listener();
}

/** Reads the packs again; one that is coming is asked after until it has ended. */
export async function reloadPacks(): Promise<void> {
  const packs = await neuralPacks();
  const share = { ...now.share };
  for (const pack of packs) if (pack.state === 'downloading' && pack.received) share[pack.id] = pack.received / (pack.bytes || 1);
  const ended = now.packs.some((pack) => pack.state === 'downloading' && packs.find((one) => one.id === pack.id)?.state === 'ready');
  set({ packs, share });
  if (ended) refreshVoices();
  if (following === null && packs.some((pack) => pack.state === 'downloading'))
    following = setTimeout(() => {
      following = null;
      void reloadPacks();
    }, FOLLOW_EVERY_MS);
}

export async function downloadPack(pack: NeuralPack): Promise<void> {
  const came = (part: number) => set({ share: { ...now.share, [pack.id]: part } });
  set({ failed: null, packs: now.packs.map((one) => (one.id === pack.id ? { ...one, state: 'downloading' } : one)) });
  came(0);
  try {
    await downloadNeuralVoice(pack.id, (received, total) => came(total > 0 ? received / total : 0));
  } catch (error) {
    // Busy: another window is fetching it, and it is followed.
    if (!/E_CANCELLED|E_BUSY/.test(String(error))) set({ failed: pack.id });
  }
  await reloadPacks();
  refreshVoices();
}

export function usePacks(): Packs {
  const packs = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => now,
  );
  useEffect(() => {
    if (!isTauriHost()) return;
    void reloadPacks();
    return onHostEvent<{ id: string; received: number; total: number }>('warraq://speech-download', ({ id, received, total }) => {
      if (total > 0) set({ share: { ...now.share, [id]: received / total } });
      if (now.packs.find((pack) => pack.id === id)?.state !== 'downloading' && following === null) void reloadPacks();
    });
  }, []);
  return packs;
}
