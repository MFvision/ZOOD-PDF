import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import type { CoreClient } from '../../core/client';
import type { Lang, TKey } from '../../i18n/messages';
import { conversationOf, setDraft } from '../chat/store';
import type { Note, useConversation } from '../chat/store';
import { firstPart, hasVoice } from './aloud';
import { wordIn } from './answers';
import { spokenAnswer } from './converse';
import { useFormTalk } from './useFormTalk';
import { useVoice } from './useVoice';

export type Talking = 'dictate' | 'converse' | 'form';

export interface ChatTalkDeps {
  /** The conversation on screen, and the document in front (the form's). */
  conversationId: number | null;
  conversation: ReturnType<typeof useConversation>;
  documentId: number | null;
  client: CoreClient;
  registry: PluginRegistry | null;
  password: string | undefined;
  bytes: () => Promise<ArrayBuffer | null>;
  lang: Lang;
  t: (key: TKey) => string;
  /** A note of the chat, in words. */
  say: (note: Note) => string;
  /** Sends words as if they had been typed and sent. */
  send: (words: string) => void;
  /** Whatever the chat is reading aloud stops. */
  hush: () => void;
}

/**
 * Talking in the chat, one way at a time: the microphone writes into the
 * input for the person to send; or the whole conversation is spoken, a
 * question and its answer in turn; or a form is filled in by its questions.
 */
export function useChatTalk(deps: ChatTalkDeps) {
  const { conversationId, conversation, documentId, lang } = deps;
  const latest = useRef(deps);
  useLayoutEffect(() => {
    latest.current = deps;
  });
  const voice = useVoice();
  const form = useFormTalk({ voice, client: deps.client, registry: deps.registry, documentId, password: deps.password, bytes: deps.bytes });
  const [now, setNow] = useState<{ kind: Talking; of: number | null } | null>(null);
  const [silent, setSilent] = useState(false);
  // Another conversation came on screen: what was being said belonged to the one before. (The form watches its own document.)
  const talking = now && (now.kind === 'form' || now.of === conversationId) ? now.kind : null;
  /** The last turn before the question was sent: what comes after it is the answer to say. */
  const awaited = useRef<{ after: number; alive: () => boolean } | null>(null);
  const talked = useRef(conversationId);
  useEffect(() => {
    if (talked.current === conversationId) return;
    talked.current = conversationId;
    if (now && now.kind !== 'form') voice.end();
  }, [conversationId, now, voice]);

  const begin = (kind: Talking) => {
    deps.hush();
    awaited.current = null;
    if (talking === 'form' && kind !== 'form') form.close();
    setNow({ kind, of: conversationId });
    if (kind !== 'dictate') void hasVoice(lang).then((has) => setSilent(!has));
  };
  const end = () => {
    awaited.current = null;
    if (now?.kind === 'form') form.close();
    else voice.end();
    setNow(null);
  };

  const fill = () => {
    begin('form');
    void form.start();
  };

  const dictate = async () => {
    begin('dictate');
    const alive = voice.begin('opening');
    const words = await voice.hear();
    if (words === null || !alive() || conversationId === null) return;
    // After what is there already: the person reads it before it is sent.
    const before = conversationOf(conversationId).draft.trim();
    setDraft(conversationId, `${before ? `${before} ` : ''}${words}`.slice(0, 2000));
    end();
  };

  const turn = async (alive: () => boolean) => {
    const words = await voice.hear();
    const id = latest.current.conversationId;
    if (words === null || !alive() || id === null) return;
    if (wordIn(words) === 'stop') {
      end();
      return;
    }
    voice.show('thinking');
    awaited.current = { after: conversationOf(id).turns.at(-1)?.id ?? 0, alive };
    latest.current.send(words);
  };
  const converse = () => {
    begin('converse');
    void turn(voice.begin('opening'));
  };

  // The answer to a spoken question is said once it is whole, and the microphone opens again.
  const { busy, review, failure, notice, turns } = conversation;
  useEffect(() => {
    const waiting = awaited.current;
    if (!waiting || busy) return;
    if (!waiting.alive()) {
      awaited.current = null;
      return;
    }
    // Something to read before it is sent, or something that went wrong: on the screen, for the person.
    const stuck = Boolean(review || failure || notice);
    const answer = stuck ? '' : spokenAnswer(turns, waiting.after, latest.current.say, lang);
    if (answer === null) return;
    awaited.current = null;
    if (!answer) {
      voice.show('paused');
      return;
    }
    const { text, more } = firstPart(answer);
    void voice.say(more ? [text, latest.current.t('talk.onScreen')] : [text]).then((went) => {
      if (went && waiting.alive()) void turn(waiting.alive);
    });
  });

  return { voice, form: { ...form, close: end }, talking, silent, fill, dictate, converse, end };
}
