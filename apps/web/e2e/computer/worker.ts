import { handleTauriRequest } from '../../../../packages/ui/src/core/host-tauri';
import { toCoreError } from '../../../../packages/ui/src/core/handlers';
import type { CoreRequest } from '../../../../packages/ui/src/core/protocol';

/**
 * Stands where the engine's worker does, and asks the engine of the Mac
 * app (`warraq-core/examples/computer_core.rs`) through the desktop's own
 * bridge. Only for the browser tests run the Mac app's way
 * (`playwright.computer.config.ts`).
 */
async function invoke(command: string, args?: unknown, options?: { headers?: Record<string, string> }): Promise<unknown> {
  const raw = args instanceof ArrayBuffer;
  const response = await fetch(`/__core/${command}`, { method: 'POST', headers: options?.headers ?? {}, body: raw ? args : JSON.stringify(args ?? {}) });
  const kind = response.headers.get('Content-Type') ?? '';
  if (kind.startsWith('text/plain')) throw new Error(await response.text());
  return kind === 'application/json' ? response.json() : response.arrayBuffer();
}
Object.assign(globalThis, { __TAURI_INTERNALS__: { invoke } });

const scope = self as unknown as { onmessage: (event: MessageEvent<CoreRequest>) => void; postMessage(message: unknown): void };
// One after the other, as the worker it stands for answers them.
let last: Promise<void> = Promise.resolve();
scope.onmessage = ({ data }) => {
  last = last.then(async () => {
    const { id, kind, ...payload } = data as CoreRequest & { kind: 'init' };
    try {
      scope.postMessage({ id, ok: true, result: await handleTauriRequest(kind, payload as never) });
    } catch (error) {
      scope.postMessage({ id, ok: false, error: toCoreError(error) });
    }
  });
};
