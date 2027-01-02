import { useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { PluginRegistry } from '@embedpdf/react-pdf-viewer';
import { ArrowUp, Check, Mic, Settings2, SkipForward, Undo2, X } from 'lucide-react';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import { askAllow } from '../../ask/settings';
import type { TKey } from '../../i18n/messages';
import { useI18n } from '../../i18n/useT';
import { openSettingsAt } from '../../settings/SettingsWindow';
import { useAppDispatch } from '../../state/AppContext';
import { FilledMarks } from '../profile/LearnCard';
import type { FormTalkState } from './useFormTalk';
import type { Phase, Voice } from './useVoice';
import './talk.css';

const PHASES: Record<Exclude<Phase, 'off' | 'over'>, TKey> = {
  reading: 'talk.reading',
  speaking: 'talk.speaking',
  opening: 'talk.starting',
  listening: 'talk.listening',
  understanding: 'talk.understanding',
  thinking: 'talk.thinking',
  paused: 'talk.paused',
};

/**
 * What is going on, as one line: who is speaking, the microphone's own
 * loudness while it is open, and the one button that fits — done speaking,
 * answer now, or speak again.
 */
export function TalkStatus({ voice, onSpeak, children }: { voice: Voice; onSpeak: () => void; children?: ReactNode }) {
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const { phase, note, needs } = voice;
  if (phase === 'off') return null;
  return (
    <>
      {phase !== 'over' && (
        <div className="talk-status" data-phase={phase}>
          <span className="talk-phase" role="status">
            {t(PHASES[phase])}
          </span>
          <span className="talk-bars" aria-hidden="true">
            {voice.bars.map((height, at) => (
              <i key={at} style={{ blockSize: `${Math.round(12 + (phase === 'listening' ? height : 0) * 88)}%` }} />
            ))}
          </span>
          {phase === 'listening' && <IconButton label={t('talk.done')} icon={<Icon of={Check} size={14} />} showLabel variant="primary" onClick={voice.done} />}
          {phase === 'speaking' && <IconButton label={t('talk.answerNow')} icon={<Icon of={Mic} size={14} />} showLabel onClick={voice.done} />}
          {phase === 'paused' && !needs && <IconButton label={t('talk.speak')} icon={<Icon of={Mic} size={14} />} showLabel variant="primary" onClick={onSpeak} />}
          {children}
        </div>
      )}
      {note && (
        <p className="talk-note" role="alert">
          {t(note)}
        </p>
      )}
      {needs && (
        <div className="talk-needs">
          <p>{t(needs === 'noEar' ? 'talk.noEar' : 'talk.micBlocked')}</p>
          {needs === 'noEar' ? (
            <IconButton label={t('talk.setUp')} icon={<Icon of={Settings2} size={14} />} showLabel variant="primary" onClick={() => openSettingsAt('ai', () => dispatch({ type: 'DIALOG', dialog: 'settings' }))} />
          ) : (
            <IconButton label={t('talk.micAllow')} icon={<Icon of={Mic} size={14} />} showLabel variant="primary" onClick={() => void askAllow('microphone')} />
          )}
        </div>
      )}
    </>
  );
}

export interface FormTalkPanelProps {
  form: FormTalkState & { answer: (words: string) => void; resume: () => Promise<void>; finish: () => void; close: () => void };
  voice: Voice;
  registry: PluginRegistry | null;
  /** This computer has no voice for the language: the questions are read, not heard. */
  silent: boolean;
}

/** The form's questions, one at a time: what is asked, what was heard, and every way to answer it — aloud, by a button, or typed. */
export function FormTalkPanel({ form, voice, registry, silent }: FormTalkPanelProps) {
  const { t, dir } = useI18n();
  const [typed, setTyped] = useState('');
  const { talk, model } = form;
  const question = talk && talk.stage !== 'over' ? talk.questions[talk.at] : undefined;
  const busy = !talk || talk.stage === 'writing';
  const host = document.querySelector('.shell-main');
  const yesNo = talk?.stage === 'confirm' || (talk?.stage === 'ask' && question?.kind === 'tick');
  const choices = talk?.stage === 'ask' && question?.kind === 'choice' ? question.choices : null;

  return (
    <section className="talk-panel" aria-label={t('talk.form.title')}>
      <header className="talk-head">
        <h4>{t('talk.form.title')}</h4>
        {talk && question && <span className="talk-count">{t('talk.form.position', { at: talk.at + 1, total: talk.questions.length })}</span>}
        <IconButton label={t('talk.form.close')} icon={<Icon of={X} size={14} />} onClick={form.close} />
      </header>
      {form.said && (
        <p className="talk-said">
          {t('talk.form.youSaid')} <bdi>{form.said}</bdi>
        </p>
      )}
      {(form.line || form.failed) && (
        <p className="talk-line" dir="auto" role={form.failed ? 'alert' : undefined} aria-live="polite">
          {form.failed ? t(form.failed) : form.line}
        </p>
      )}
      {silent && question && <p className="talk-note">{t('talk.noVoice')}</p>}
      <TalkStatus voice={voice} onSpeak={() => void form.resume()} />
      {question && (
        <>
          {yesNo && (
            <div className="talk-answers">
              <IconButton label={t('talk.form.yes')} icon={<Icon of={Check} size={14} />} showLabel variant="primary" disabled={busy} onClick={() => form.answer(t('talk.form.yes'))} />
              <IconButton label={t('talk.form.no')} icon={<Icon of={X} size={14} />} showLabel disabled={busy} onClick={() => form.answer(t('talk.form.no'))} />
            </div>
          )}
          {choices && (
            <ul className="talk-choices" aria-label={t('talk.form.choices')}>
              {choices.map((choice) => (
                <li key={choice.label}>
                  <button type="button" className="ai-chip" dir="auto" disabled={busy} onClick={() => form.answer(choice.label)}>
                    {choice.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form noValidate
            className="talk-type"
            onSubmit={(event) => {
              event.preventDefault();
              if (typed.trim() === '') return;
              form.answer(typed);
              setTyped('');
            }}
          >
            <input className="text-input" aria-label={t('talk.form.answer')} placeholder={t('talk.form.placeholder')} dir={typed ? 'auto' : dir} maxLength={400} autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
            <IconButton label={t('ai.chat.send')} icon={<Icon of={ArrowUp} size={14} />} type="submit" disabled={busy || typed.trim() === ''} />
          </form>
        </>
      )}
      {talk && (question || talk.written.length > 0) && (
        <div className="talk-more">
          {question && <IconButton label={t('talk.form.skip')} icon={<Icon of={SkipForward} size={14} mirror />} showLabel disabled={busy} onClick={() => form.answer(t('talk.form.skip'))} />}
          {talk.written.length > 0 && <IconButton label={t('talk.form.undo')} icon={<Icon of={Undo2} size={14} mirror />} showLabel disabled={busy} onClick={() => form.answer(dir === 'rtl' ? 'تراجع' : 'undo')} />}
          {question && <IconButton label={t('talk.end')} icon={<Icon of={X} size={14} />} showLabel disabled={busy} onClick={form.finish} />}
        </div>
      )}
      {question && model && registry && host && createPortal(<FilledMarks registry={registry} model={model} names={question.names} />, host)}
    </section>
  );
}
