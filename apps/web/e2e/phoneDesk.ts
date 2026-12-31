import type { Page } from '@playwright/test';

export const fromPhone = (page: Page, message: unknown) =>
  page.evaluate((said) => (window as unknown as { __phone: (message: unknown) => void }).__phone(said), message);

/**
 * The desktop app with a phone joined and `path` opened from outside, played
 * by a stand-in for the host as in `open-from-outside.spec.ts`. The engine is
 * the real one.
 */
export async function desktopWithPhone(page: Page, path: string, file: string) {
  await page.addInitScript(
    (given) => {
      const callbacks = new Map<number, (payload: unknown) => void>();
      const listening = new Map<string, number[]>();
      let next = 1;
      const waiting = [{ path: given.path, tool: null }];
      const pictures: string[] = [];
      const sent: unknown[] = [];
      const answers: unknown[] = [];
      const status = { running: true, url: null, qr: null, codeUntil: null, address: null, phones: [{ peer: 1, device: 'd', name: 'Phone' }], remembered: [], pcControl: false, pcControlAvailable: true, clipboard: false, clipboardAvailable: true, keepReady: false, waiting: 0, pcPairing: false, codeUsed: true };
      const stub = {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: (callback: (payload: unknown) => void) => {
          callbacks.set(next, callback);
          return next++;
        },
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: (cmd: string, args: { event?: string; handler?: number; message?: { t: string; page: number; width: number } }) => {
          switch (cmd) {
            case 'open_requests':
              return Promise.resolve(waiting.splice(0));
            case 'read_file_bytes':
              return Promise.resolve(Uint8Array.from(atob(given.file), (c) => c.charCodeAt(0)).buffer);
            case 'remote_status':
              return Promise.resolve(status);
            case 'remote_fullscreen':
              return Promise.resolve(true);
            case 'remote_send':
              sent.push(args.message);
              if (args.message?.t === 'picture') pictures.push(`${args.message.page}:${args.message.width}`);
              return Promise.resolve(null);
            case 'plugin:event|listen':
              listening.set(args.event ?? '', [...(listening.get(args.event ?? '') ?? []), args.handler ?? 0]);
              return Promise.resolve(next++);
            case 'remote_pair_answer':
              answers.push(args);
              return Promise.resolve(true);
            case 'session_load':
            case 'session_save':
            case 'plugin:event|unlisten':
              return Promise.resolve(null);
            default:
              return Promise.reject(new Error(`not played by this stand-in: ${cmd}`));
          }
        },
      };
      let shown = false;
      window.Worker = new Proxy(window.Worker, {
        construct(target, parameters) {
          const made = Reflect.construct(target, parameters) as Worker;
          shown = true;
          return made;
        },
      });
      Object.defineProperty(window, '__TAURI_INTERNALS__', { get: () => (shown ? stub : undefined), configurable: true });
      const w = window as unknown as Record<string, unknown>;
      w.__pictures = pictures;
      w.__sent = sent;
      w.__answers = answers;
      w.__emit = (event: string, payload: unknown) => (listening.get(event) ?? []).forEach((id) => callbacks.get(id)?.({ event, payload }));
      w.__phone = (message: unknown) => (w.__emit as (event: string, payload: unknown) => void)('warraq://remote-message', { peer: 1, message });
    },
    { path, file },
  );
  await page.goto('/');
}

/** What the PC sent to the phone so far. */
export const sentToPhone = (page: Page) => page.evaluate(() => (window as unknown as { __sent: Record<string, unknown>[] }).__sent.map((message) => ({ ...message })));

/** An event from the desktop host, by its name. */
export const fromHost = (page: Page, event: string, payload: unknown) =>
  page.evaluate(([name, said]) => (window as unknown as { __emit: (event: string, payload: unknown) => void }).__emit(name as string, said), [event, payload] as const);
