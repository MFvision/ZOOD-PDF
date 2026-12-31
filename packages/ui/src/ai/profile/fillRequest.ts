/**
 * "Autofill" asked for from outside My details (the quick options over a file
 * just shared): left here for `WalletFill`, which takes it when the form is
 * ready, or at once if it is open. As `ai/request.ts` does for the chat.
 */
let pending = false;
const listeners = new Set<() => void>();

export function requestWalletFill(): void {
  pending = true;
  for (const listener of [...listeners]) listener();
}

/** Runs `start` once for a request left before or made while listening. */
export function onWalletFillRequest(start: () => void): () => void {
  const take = () => {
    if (!pending) return;
    pending = false;
    start();
  };
  listeners.add(take);
  take();
  return () => listeners.delete(take);
}
