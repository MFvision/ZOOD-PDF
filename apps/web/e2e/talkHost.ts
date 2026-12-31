import type { Page } from '@playwright/test';

/**
 * The desktop host as the chat's talking needs it, played in the page: a
 * microphone whose loudness comes from a person who answers what was just
 * said to them, the hearing model's words for it, and a voice that keeps
 * what it said. The engine is the real one (WebAssembly), and so is
 * everything the interface does. What a real microphone, a real voice and
 * the real hearing model do is not proven by this.
 */
export interface TalkHost {
  /** The person: given all that was said since they last spoke, what they answer; null keeps them quiet. */
  person: (said: string) => string | null;
  /** The details kept in My details. */
  wallet?: unknown;
  /** The hearing model is on the computer (yes when not given). */
  ear?: boolean;
  microphone?: 'allowed' | 'denied';
  /** The voices installed. */
  voices?: ('ar' | 'en')[];
  /** Milliseconds each thing takes to say. */
  sayingMs?: number;
}

export async function installTalkHost(page: Page, host: TalkHost): Promise<void> {
  await page.exposeFunction('__person', (said: string) => host.person(said));
  await page.addInitScript(
    ({ wallet, ear, microphone, voices, sayingMs }) => {
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32', configurable: true });
      const w = window as unknown as Record<string, unknown>;
      const person = w.__person as (said: string) => Promise<string | null>;
      const callbacks = new Map<number, (payload: unknown) => void>();
      const listening = new Map<string, number[]>();
      const record = { calls: [] as string[], said: [] as string[], open: false, listens: 0, saved: [] as string[], wallet: wallet ? JSON.stringify(wallet) : null };
      let next = 1;
      let unheard = '';
      let turn = 0;
      let words: string | null = null;
      let cut: (() => void) | null = null;
      const emit = (event: string, payload: unknown) => {
        for (const handler of listening.get(event) ?? []) callbacks.get(handler)?.({ event, payload });
      };
      const stub = {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: (callback: (payload: unknown) => void) => {
          callbacks.set(next, callback);
          return next++;
        },
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: async (cmd: string, args: Record<string, unknown> | undefined): Promise<unknown> => {
          if (!cmd.startsWith('plugin:event')) record.calls.push(cmd);
          switch (cmd) {
            case 'plugin:event|listen': {
              const event = String(args?.event ?? '');
              listening.set(event, [...(listening.get(event) ?? []), Number(args?.handler ?? 0)]);
              return next++;
            }
            case 'plugin:event|unlisten':
              return null;
            // A first start: no tabs of last time, no signatures, nothing waiting to be opened.
            case 'open_requests':
              return [];
            case 'session_load':
            case 'session_save':
            case 'saved_signatures_get':
              return null;
            case 'ai_memory_bytes':
              return 16 * 1024 ** 3;
            case 'ai_model_status':
              return { state: ear && String(args?.id).includes('asr') ? 'ready' : 'missing', bytes: 1 };
            case 'ask_access':
              return { applies: false, microphone, input: true, accessibility: true };
            case 'profile_get':
              return record.wallet;
            case 'profile_set':
              record.wallet = String(args?.json);
              return null;
            case 'speech_engine':
              return 'apple';
            case 'speech_voices':
              return voices.map((lang) => ({ id: lang, name: lang, lang: lang === 'ar' ? 'ar-SA' : 'en-US', quality: 'premium' }));
            case 'speech_speak': {
              const text = String(args?.text);
              // Spoken over an open microphone, it would hear itself.
              if (record.open) record.said.push('SPOKE OVER THE MICROPHONE');
              record.said.push(text);
              unheard = `${unheard} ${text}`.trim();
              await new Promise<void>((resolve) => {
                cut = resolve;
                setTimeout(resolve, sayingMs);
              });
              return null;
            }
            case 'speech_stop':
              cut?.();
              return null;
            case 'talk_listen': {
              record.listens += 1;
              record.open = true;
              const mine = (turn += 1);
              words = await person(unheard);
              if (words !== null) unheard = '';
              // Loud for a third of a second when they answer, then the quiet of the room.
              let sent = 0;
              const timer = setInterval(() => {
                if (!record.open || turn !== mine) return clearInterval(timer);
                emit('talk://level', words !== null && sent < 6 ? 0.5 : 0.001);
                sent += 1;
              }, 50);
              return mine;
            }
            case 'talk_stop':
              record.open = false;
              return 1;
            case 'talk_drop':
              record.open = false;
              return null;
            case 'talk_transcribe':
              return words ?? '';
            case 'plugin:dialog|save':
              return 'C:\\Users\\Sami\\Documents\\saved.pdf';
            case 'save_file': {
              const bytes = args as unknown as Uint8Array;
              let text = '';
              for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
              record.saved.push(btoa(text));
              return null;
            }
            default:
              throw new Error(`not played by this stand-in: ${cmd}`);
          }
        },
      };
      w.__talk = record;
      w.__emitTalk = emit;
      // Seen as the desktop only once the engine's worker is made, so that the engine is the real one (as in settingsProof.ts).
      let shown = false;
      window.Worker = new Proxy(window.Worker, {
        construct(target, parameters) {
          const made = Reflect.construct(target, parameters) as Worker;
          shown = true;
          return made;
        },
      });
      Object.defineProperty(window, '__TAURI_INTERNALS__', { get: () => (shown ? stub : undefined), configurable: true });
    },
    { wallet: host.wallet ?? null, ear: host.ear ?? true, microphone: host.microphone ?? 'allowed', voices: host.voices ?? ['ar', 'en'], sayingMs: host.sayingMs ?? 20 },
  );
}

export interface TalkRecord {
  calls: string[];
  said: string[];
  open: boolean;
  listens: number;
  /** Files saved, base64. */
  saved: string[];
  wallet: string | null;
}

export const talkRecord = (page: Page): Promise<TalkRecord> => page.evaluate(() => (window as unknown as { __talk: TalkRecord }).__talk);
/** The host tells the page something. */
export const tellPage = (page: Page, event: string, payload: unknown) =>
  page.evaluate(([name, sent]) => (window as unknown as { __emitTalk: (event: string, payload: unknown) => void }).__emitTalk(name as string, sent), [event, payload] as const);
