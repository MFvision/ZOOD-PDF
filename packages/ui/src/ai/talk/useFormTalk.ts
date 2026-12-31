import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import type { CoreClient } from '../../core/client';
import { onlyLogged } from '../../core/failures';
import { own } from '../../core/own';
import { formScope, showPagePoint } from '../../forms/embedForms';
import type { FormModel } from '../../forms/formTypes';
import { useI18n } from '../../i18n/useT';
import type { Lang, TKey } from '../../i18n/messages';
import { lessonsFromForm } from '../profile/learn';
import type { TypedField } from '../profile/learn';
import { offerLessons } from '../profile/learnQueue';
import { loadWallet } from '../profile/walletState';
import type { Wallet } from '../profile/wallet';
import { shownText, spokenPieces } from './aloud';
import { restore, writeAnswer } from './fillForm';
import { questionsOf, readForm } from './formQuestions';
import type { Values } from './formQuestions';
import { answersIn, begin, ended, heard, kept, refused, wrote } from './formTalk';
import type { FormTalk, Step } from './formTalk';
import { QUIET_AFTER_ANSWER_MS, QUIET_AFTER_YES_MS } from './host';
import type { Hearing } from './host';
import type { Voice } from './useVoice';

export interface FormTalkState {
  talk: FormTalk | null;
  model: FormModel | null;
  /** What ZOOD said last, and what the person answered before it. */
  line: string;
  said: string;
  /** Why there is no conversation. */
  failed: TKey | null;
}

const NONE: FormTalkState = { talk: null, model: null, line: '', said: '', failed: null };

export interface FormTalkDeps {
  voice: Voice;
  client: CoreClient;
  registry: PluginRegistry | null;
  /** The document on screen: another one ends the conversation before anything is written into it. */
  documentId: number | null;
  password: string | undefined;
  bytes: () => Promise<ArrayBuffer | null>;
}

/** How the answer to the question on hand is listened for. */
const hearing = (talk: FormTalk, lang: Lang): Hearing => ({
  patience: talk.stage === 'confirm' || talk.questions[talk.at]?.kind === 'tick' ? QUIET_AFTER_YES_MS : QUIET_AFTER_ANSWER_MS,
  langs: answersIn(talk, lang),
});

const empty = (value: string | undefined) => value === undefined || value.trim() === '' || value.toLowerCase() === 'off';

/**
 * The form conversation (`formTalk.ts`) with its voice, its microphone and
 * the form on the screen. What is asked, answered and written stays here:
 * none of it is a message of the chat, which may be kept on the device and
 * read by a model.
 */
export function useFormTalk(deps: FormTalkDeps) {
  const { t, lang } = useI18n();
  const [state, setState] = useState<FormTalkState>(NONE);
  const latest = useRef(deps);
  useLayoutEffect(() => {
    latest.current = deps;
  });
  const { voice, documentId } = deps;
  const going = useRef<{ talk: FormTalk; model: FormModel; document: number | null; wallet: Wallet | null; asked: Values; alive: () => boolean; offered: boolean } | null>(null);

  /** The form on the screen, while it is still the one that was read. */
  const view = useCallback(() => {
    const now = going.current;
    const { registry, documentId: id } = latest.current;
    return now && registry && id === now.document ? formScope(registry) : null;
  }, []);

  /** What was filled in and My details does not hold: offered on the card it always is, kept only when the person says so. */
  const offer = useCallback((talk: FormTalk, wallet: Wallet | null) => {
    const profile = wallet?.profiles[0];
    if (!wallet?.learnOn || !profile) return;
    const typed = talk.written.flatMap((one): TypedField[] => {
      const question = talk.questions[one.at];
      if (question?.kind !== 'text' || !question.lesson || one.value === question.known) return [];
      return [{ ...question.lesson, value: one.iso && question.takes === 'date' ? one.iso : one.value, ...(one.iso ? {} : { maxLength: question.box.maxLength }) }];
    });
    offerLessons({ from: 'chat', lessons: lessonsFromForm(typed, profile, wallet) });
  }, []);

  /** Does what a step asks, says what it says, and listens for the answer; and so on, until the end. */
  const run = useCallback(
    async (first: Step, said = '') => {
      const now = going.current;
      if (!now) return;
      let step = first;
      let answer = said;
      const changed = () => {
        voice.show('over');
        going.current = null;
        setState({ ...NONE, failed: 'talk.form.changed' });
      };
      while (now.alive()) {
        const form = view();
        if (!form) return changed();
        now.talk = step.talk;
        if (step.restore) await restore(form, step.restore);
        if (step.write) {
          setState((shown) => ({ ...shown, talk: now.talk, said: answer }));
          const outcome = await writeAnswer(latest.current.client, now.model, form, step.write.set, step.write.or, now.asked).catch((error: unknown) => {
            onlyLogged('writing an answer into the form')(error);
            return { kind: 'refused', reason: null } as const;
          });
          if (!now.alive()) return;
          step = outcome.kind === 'wrote' ? wrote(step.talk, outcome.before, lang) : outcome.kind === 'kept' ? kept(step.talk, lang) : refused(step.talk, outcome.reason, lang);
          now.talk = step.talk;
        }
        // Filled in by hand since: nothing to ask.
        const live = form.getFormValues();
        let guard = now.talk.questions.length;
        while (guard > 0 && now.talk.stage !== 'over' && !now.talk.written.some((one) => one.at === now.talk.at) && now.talk.questions[now.talk.at]?.names.some((name) => !empty(own(live, name)) && own(live, name) !== own(now.asked, name))) {
          step = kept(now.talk, lang);
          now.talk = step.talk;
          guard -= 1;
        }
        now.asked = live;
        const question = now.talk.stage === 'over' ? undefined : now.talk.questions[now.talk.at];
        setState({ talk: now.talk, model: now.model, line: shownText(step.say, t), said: answer, failed: null });
        if (question && latest.current.registry) showPagePoint(latest.current.registry, question.page, question.rect[0], Math.max(0, question.rect[1] - 120));
        if (now.talk.stage === 'over' && !now.offered) {
          now.offered = true;
          offer(now.talk, now.wallet);
        }

        if (!(await voice.say(spokenPieces(step.say, t, lang)))) return;
        if (now.talk.stage === 'over') {
          voice.show('over');
          return;
        }
        const words = await voice.hear(hearing(now.talk, lang));
        if (words === null || !now.alive()) return;
        answer = words;
        step = heard(now.talk, words, { lang, today: new Date() });
      }
    },
    [voice, view, offer, t, lang],
  );

  const start = useCallback(async () => {
    const alive = voice.begin('reading');
    going.current = null;
    setState(NONE);
    const { registry, client, bytes, password, documentId: id } = latest.current;
    const fail = (key: TKey) => {
      voice.show('over');
      setState({ ...NONE, failed: key });
    };
    try {
      const file = await bytes();
      const form = registry ? formScope(registry) : null;
      if (!alive()) return;
      if (!file || !form) return fail('talk.form.unread');
      const [{ model, linesOf }, wallet] = await Promise.all([
        readForm(client, file, password),
        // Without My details every question is simply asked; that they could not be read is said by `loadWallet`.
        loadWallet(t('wallet.me')).catch((error: unknown) => {
          onlyLogged('reading My details for the form')(error);
          return null;
        }),
      ]);
      if (!alive()) return;
      const live = form.getFormValues();
      const { questions, left } = questionsOf(model, linesOf, live, wallet?.profiles[0] ?? null, wallet);
      const first = begin(questions, left, lang);
      going.current = { talk: first.talk, model, document: id, wallet, asked: live, alive, offered: false };
      await run(first);
    } catch (error) {
      onlyLogged('reading the form to fill in by talking')(error);
      if (alive()) fail('talk.form.unread');
    }
  }, [voice, run, t, lang]);

  /** An answer typed, or given by a button: in the place of whatever is being said or heard. */
  const answer = useCallback(
    (words: string) => {
      const now = going.current;
      if (!now || now.talk.stage === 'writing' || words.trim() === '') return;
      voice.hold();
      void run(heard(now.talk, words, { lang, today: new Date() }), words.trim());
    },
    [voice, run, lang],
  );

  /** Listens again after a pause. */
  const resume = useCallback(async () => {
    const now = going.current;
    if (!now || now.talk.stage === 'over' || now.talk.stage === 'writing') return;
    voice.hold();
    const words = await voice.hear(hearing(now.talk, lang));
    if (words !== null && now.alive()) await run(heard(now.talk, words, { lang, today: new Date() }), words);
  }, [voice, run, lang]);

  /** The Stop button: the end is said as "stop" says it, and nothing more is written. */
  const finish = useCallback(() => {
    const now = going.current;
    if (!now || now.talk.stage === 'over' || now.talk.stage === 'writing') return;
    voice.hold();
    void run(ended(now.talk, lang));
  }, [voice, run, lang]);

  const close = useCallback(() => {
    going.current = null;
    setState(NONE);
    voice.end();
  }, [voice]);

  // Another document in front, or none: nothing said for this form is written into that one.
  useEffect(() => {
    const now = going.current;
    if (!now || now.document === documentId) return;
    going.current = null;
    voice.end();
    voice.show('over');
    setState({ ...NONE, failed: 'talk.form.changed' });
  }, [documentId, voice]);

  return { ...state, start, answer, resume, finish, close };
}
