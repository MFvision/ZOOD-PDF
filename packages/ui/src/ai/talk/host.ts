/**
 * The chat's own microphone, in the desktop app (`src-tauri/src/ask/talk.rs`):
 * one turn of listening, ended when the person goes quiet, and what was said
 * as text, read by the hearing model on this computer. The sound is never
 * kept and never leaves it.
 */
import { invokeHost, onHostEvent } from '../../core/host-tauri';
import { onlyLogged } from '../../core/failures';
import type { Lang } from '../../i18n/messages';
import { NOTHING_SAID_MS, quietEnough, watchQuiet } from '../../ask/listen';
import { machineMemoryGiB } from '../device/useDeviceModel';
import { askAccess, readAskPreferences, readyEar, voiceAvailable } from '../../ask/settings';

/** Quiet this long ends an answer to a form: shorter than for a question, which is thought up while it is said. */
export const QUIET_AFTER_ANSWER_MS = 1800;
/** …and this long ends a yes or a no. */
export const QUIET_AFTER_YES_MS = 1100;
/** Nobody asks for longer; the host stops at a minute by itself. */
const LONGEST_MS = 55_000;
/** How often the quiet is looked at when the host sends no loudness: a microphone that gives nothing must still end. */
const LOOK_MS = 250;

/** Why nothing can be heard yet. */
export type NotReady = 'noEar' | 'micBlocked';
/** How a turn of listening ended. */
export type Heard = { kind: 'said'; text: string } | { kind: 'nothing' | 'aside' | 'stopped' | 'micFailed' | 'notUnderstood' };

/** Whether talking is offered at all: the desktop app, on Windows or a Mac. */
export const canTalk = (): boolean => voiceAvailable();

/** What stands between the person and speaking, or null. */
export async function notReady(): Promise<NotReady | null> {
  if (!(await readyEar(await machineMemoryGiB()))) return 'noEar';
  // A Mac gives silence, not an error, when it does not allow the microphone.
  const access = await askAccess();
  return access?.microphone === 'denied' ? 'micBlocked' : null;
}

let requests = 0;

export interface Listening {
  /** How it ended. Never rejects. */
  heard: Promise<Heard>;
  /** The person is done: what was said is read now. */
  done(): void;
  /** Never mind: nothing is read. */
  stop(): void;
}

export interface Hearing {
  /** How long a quiet ends it; not given, as long as for a question. */
  patience?: number;
  /** The languages the answer can be in; not given, any. A lone short word says too little for the model to tell. */
  langs?: readonly Lang[];
}

/** Listens once. */
export function listenOnce(on: { level(level: number): void; opened(): void; understanding(): void }, { patience, langs }: Hearing = {}): Listening {
  let stopped = false;
  let finish: (() => void) | null = null;
  let wantsDone = false;
  let request: string | null = null;
  const drop = () => void invokeHost('talk_drop').catch(onlyLogged('closing the microphone'));

  const run = async (): Promise<Heard> => {
    const ear = await readyEar(await machineMemoryGiB());
    if (stopped) return { kind: 'stopped' };
    if (!ear) return { kind: 'micFailed' };
    let turn: number;
    try {
      turn = (await invokeHost('talk_listen')) as number;
    } catch (error) {
      if (stopped) return { kind: 'stopped' };
      return { kind: /E_BUSY|E_ASIDE/.test(String(error)) ? 'aside' : 'micFailed' };
    }
    if (stopped) {
      drop();
      return { kind: 'stopped' };
    }
    on.opened();
    const ended = await new Promise<'done' | 'nothing' | 'aside' | 'stopped'>((resolve) => {
      const now = () => performance.now();
      const watch = watchQuiet(now());
      let last = now();
      const look = (level: number) => {
        const at = now();
        const over = quietEnough(watch, at, level);
        if (watch.lastLoud === null) {
          if (over || at - watch.started >= NOTHING_SAID_MS) resolve('nothing');
        } else if (over || (patience !== undefined && at - watch.lastLoud >= patience) || at - watch.started >= LONGEST_MS) resolve('done');
      };
      const stopLevel = onHostEvent<number>('talk://level', (level) => {
        last = now();
        if (typeof level !== 'number' || !Number.isFinite(level)) return;
        on.level(level);
        look(level);
      });
      const stopAside = onHostEvent<unknown>('talk://aside', () => resolve('aside'));
      const timer = setInterval(() => now() - last >= LOOK_MS && look(0), LOOK_MS);
      finish = () => resolve(stopped ? 'stopped' : 'done');
      if (wantsDone) finish();
      cleanUp = () => {
        stopLevel();
        stopAside();
        clearInterval(timer);
      };
    });
    cleanUp();
    if (ended === 'aside') return { kind: 'aside' };
    if (ended !== 'done') {
      drop();
      return { kind: ended };
    }
    on.understanding();
    try {
      await invokeHost('talk_stop', { turn });
      if (stopped) {
        drop();
        return { kind: 'stopped' };
      }
      request = `talk-${(requests += 1)}`;
      const text = String(await invokeHost('talk_transcribe', { id: request, model: ear.id, words: readAskPreferences().words, langs: langs ?? null, turn })).trim();
      if (stopped) return { kind: 'stopped' };
      return text ? { kind: 'said', text } : { kind: 'nothing' };
    } catch (error) {
      if (stopped) return { kind: 'stopped' };
      return { kind: /E_ASIDE/.test(String(error)) ? 'aside' : /E_MIC/.test(String(error)) ? 'micFailed' : 'notUnderstood' };
    }
  };
  let cleanUp: () => void = () => undefined;

  return {
    heard: run(),
    done: () => {
      wantsDone = true;
      finish?.();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      finish?.();
      if (request) void invokeHost('ai_cancel', { id: request }).catch(onlyLogged('stopping the hearing model'));
    },
  };
}
