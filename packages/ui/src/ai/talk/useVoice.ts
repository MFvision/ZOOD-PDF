import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BARS, pushLevel } from '../../ask/listen';
import type { TKey } from '../../i18n/messages';
import { hush, sayAloud } from './aloud';
import { listenOnce, notReady } from './host';
import type { Heard, Listening, NotReady } from './host';

/** What the conversation is doing, as the person sees it. */
export type Phase = 'off' | 'reading' | 'speaking' | 'opening' | 'listening' | 'understanding' | 'thinking' | 'paused' | 'over';

export interface Voice {
  phase: Phase;
  bars: readonly number[];
  /** Why it is paused, in words. */
  note: TKey | null;
  /** What has to be set up before anything can be heard. */
  needs: NotReady | null;
  /** Begins a conversation: whatever went on before is over. Answers whether it still is the one going on. */
  begin(phase: Phase): () => boolean;
  show(phase: Phase, note?: TKey | null): void;
  /** Says the stretches. False when the conversation ended meanwhile. */
  say(pieces: readonly string[]): Promise<boolean>;
  /** Listens once. Null when nothing was said to act on: the conversation is paused, and says why. */
  hear(patience?: number): Promise<string | null>;
  /** The person is done speaking; or, while ZOOD speaks, would rather answer now. */
  done(): void;
  /** Everything stops: the voice, the microphone, the conversation. */
  end(): void;
  /** The voice and the microphone stop; the conversation goes on (an answer was typed). */
  hold(): void;
}

const NOTES: Record<Exclude<Heard['kind'], 'said' | 'stopped'>, TKey> = {
  nothing: 'talk.nothingHeard',
  aside: 'talk.aside',
  micFailed: 'talk.micFailed',
  notUnderstood: 'talk.notUnderstood',
};
const FLAT: readonly number[] = Array.from({ length: BARS }, () => 0);

/**
 * One conversation's mouth and ear, for the chat: a voice that speaks and a
 * microphone that opens only once it has gone quiet, so ZOOD never answers
 * itself. Everything stops when the chat goes away.
 */
export function useVoice(): Voice {
  const [phase, setPhase] = useState<Phase>('off');
  const [bars, setBars] = useState<readonly number[]>(FLAT);
  const [note, setNote] = useState<TKey | null>(null);
  const [needs, setNeeds] = useState<NotReady | null>(null);
  const round = useRef(0);
  /** Counts what is being said or heard, so that a typed answer takes its place. */
  const step = useRef(0);
  const ear = useRef<Listening | null>(null);
  const speaking = useRef(false);

  const quiet = useCallback(() => {
    step.current += 1;
    ear.current?.stop();
    ear.current = null;
    if (speaking.current) hush();
    speaking.current = false;
  }, []);
  useEffect(
    () => () => {
      round.current += 1;
      quiet();
    },
    [quiet],
  );

  const show = useCallback((next: Phase, why: TKey | null = null) => {
    setPhase(next);
    setNote(why);
  }, []);
  const begin = useCallback(
    (next: Phase) => {
      quiet();
      const mine = (round.current += 1);
      setNeeds(null);
      show(next);
      return () => round.current === mine;
    },
    [quiet, show],
  );
  const say = useCallback(
    async (pieces: readonly string[]) => {
      const mine = round.current;
      const at = step.current;
      speaking.current = true;
      show('speaking');
      await sayAloud(pieces);
      if (step.current === at) speaking.current = false;
      return round.current === mine && step.current === at;
    },
    [show],
  );
  const hear = useCallback(
    async (patience?: number) => {
      const mine = round.current;
      const at = step.current;
      const mineStill = () => round.current === mine && step.current === at;
      show('opening');
      setBars(FLAT);
      const missing = await notReady();
      if (!mineStill()) return null;
      setNeeds(missing);
      if (missing) {
        show('paused');
        return null;
      }
      const listening = listenOnce(
        {
          opened: () => mineStill() && setPhase('listening'),
          level: (level) => mineStill() && setBars((now) => pushLevel(now, level)),
          understanding: () => mineStill() && setPhase('understanding'),
        },
        patience,
      );
      ear.current = listening;
      const heard = await listening.heard;
      if (!mineStill()) return null;
      ear.current = null;
      if (heard.kind === 'said') return heard.text;
      show('paused', heard.kind === 'stopped' ? null : NOTES[heard.kind]);
      return null;
    },
    [show],
  );
  const done = useCallback(() => {
    // Cut off, `say` ends as if all had been said, and the microphone opens.
    if (speaking.current) hush();
    else ear.current?.done();
  }, []);
  const end = useCallback(() => {
    round.current += 1;
    quiet();
    show('off');
  }, [quiet, show]);
  const hold = quiet;

  return useMemo(() => ({ phase, bars, note, needs, begin, show, say, hear, done, end, hold }), [phase, bars, note, needs, begin, show, say, hear, done, end, hold]);
}
