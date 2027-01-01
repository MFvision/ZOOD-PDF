import { useEffect, useId, useReducer, useState } from 'react';
import './askSettings.css';
import { DeviceSection } from '../ai/device/DeviceSection';
import { formatBytes, modelBytes, shortModelName } from '../ai/device/models';
import { machineMemoryGiB, useDeviceModel } from '../ai/device/useDeviceModel';
import { useI18n } from '../i18n/useT';
import { ActionRow, Pick, Row, Toggle } from '../settings/controls';
import { NaturalVoices } from '../speech/NaturalVoices';
import { refreshVoices, useReadAloud } from '../speech/readAloud';
import { ShortcutField } from '../settings/ShortcutField';
import { formatShortcut } from '../shell/menuModel';
import { isolate } from '../signatures/model';
import { useAppDispatch } from '../state/AppContext';
import { openTourAt } from '../tour/openAt';
import { AskHistory } from './AskHistory';
import { AskMemory } from './AskMemory';
import { AskSetup } from './AskSetup';
import { configurePresence, presenceSettings } from './presence';
import { quickModel } from './quick';
import { noteAskReady } from './ReadyHint';
import {
  askAccess,
  askAllow,
  brainChoices,
  fitsMemory,
  chosenBrain,
  configureAsk,
  DEFAULT_SHORTCUT,
  defaultBrainFor,
  earFor,
  earModels,
  forgiveModel,
  loadStruck,
  microphones,
  onMac,
  ONE_TAPS,
  TALK_BACKS,
  oneTapDoes,
  parseWords,
  readAskPreferences,
  struckBrains,
  TAP_KEYS,
  tapKeyLabel,
  tooMuch,
  voiceAvailable,
  writeAskPreferences,
} from './settings';
import type { AskAccess, AskPreferences, AskReadiness, Microphone } from './settings';
import { MAX_ABOUT, MAX_EXAMPLES, readStyle, writeStyle } from './style';
import type { WritingStyle } from './style';

/**
 * Settings › AI › Ask ZOOD: the one-button setup until it is all there; on
 * or off; the tap key (once listens until tapped again — or opens a box to
 * type a request — twice drafts a reply where the cursor is); the glow
 * while it listens; the keys to hold to speak; the model that decides (the one that also reads the
 * screen, or the lighter text model) and whether it may see the screen;
 * how the person writes; and the downloads it needs — each with its size,
 * licence and checksum said before anything is fetched. The host listens
 * only for what the downloaded models can answer.
 */
export function AskSettings() {
  const { t, lang } = useI18n();
  const dispatch = useAppDispatch();
  const [prefs, setPrefs] = useState<AskPreferences>(readAskPreferences);
  const [style, setStyle] = useState<WritingStyle>(readStyle);
  const [memory, setMemory] = useState<number | null>(null);
  const [ready, setReady] = useState<AskReadiness | null>(null);
  const [refused, setRefused] = useState(false);
  /** The host could not save the change, so it kept the settings it had. */
  const [notKept, setNotKept] = useState(false);
  const [access, setAccess] = useState<AskAccess | null>(null);
  /** The ZOOD bubble is on the screen (`src-tauri/src/presence.rs`); null outside the desktop. */
  const [bubble, setBubble] = useState<boolean | null>(null);
  useEffect(() => {
    void presenceSettings().then((presence) => setBubble(presence?.bubble ?? null));
  }, []);
  // The models this computer could not carry (`ai_health.rs`), read from the host as Settings opens
  // and drawn with once they are known: the model shown is then the one Ask ZOOD really uses here,
  // the list says which one went out, and choosing a model by its name gives it another chance.
  const [, drawAgain] = useReducer((times: number) => times + 1, 0);
  useEffect(() => {
    let live = true;
    void loadStruck().then(() => live && drawAgain());
    return () => {
      live = false;
    };
  }, []);
  const brain = chosenBrain(prefs, memory);
  // A model bigger than this computer's memory is not offered: it would freeze it.
  const brains = brainChoices().filter((model) => fitsMemory(model, memory));
  /** The model that went out, while a larger one than the one now used is held back and can be chosen again. */
  const wentOut = brains.some((model) => model.bytes > brain.bytes && tooMuch(model)) ? struckBrains()[0] : undefined;
  const voice = voiceAvailable();
  const ear = earFor(memory);
  const earView = useDeviceModel(ear?.id ?? null);
  // An ear downloaded before this machine's better one: it keeps listening
  // until the better one is here, then can be deleted.
  const olderEar = earModels().find((model) => model.id !== ear?.id);
  const olderEarView = useDeviceModel(olderEar?.id ?? null);
  const [mics, setMics] = useState<Microphone[]>([]);
  useEffect(() => {
    let live = true;
    const read = () => void microphones().then((found) => live && setMics(found));
    read();
    // A headset plugged in while the settings are open shows when the window comes back.
    window.addEventListener('focus', read);
    return () => {
      live = false;
      window.removeEventListener('focus', read);
    };
  }, []);
  const [wordsText, setWordsText] = useState(() => readAskPreferences().words.join('\n'));
  const wordsId = useId();
  const brainView = useDeviceModel(brain.id);
  const quickView = useDeviceModel(quickModel()?.id ?? null);
  // Talk back before a natural voice is downloaded: the way to one, beside it.
  const reading = useReadAloud();
  useEffect(() => {
    refreshVoices();
  }, []);
  const naturalOffered = reading.engine === 'neural' || reading.engine === 'apple';
  const aboutId = useId();
  const examplesId = useId();

  useEffect(() => {
    let live = true;
    void machineMemoryGiB().then((value) => live && setMemory(value));
    return () => {
      live = false;
    };
  }, []);

  // A Mac's permissions: read again whenever the window comes back, as it
  // does from System Settings once a switch is turned on.
  useEffect(() => {
    let live = true;
    const read = () => void askAccess().then((value) => live && setAccess(value));
    read();
    window.addEventListener('focus', read);
    return () => {
      live = false;
      window.removeEventListener('focus', read);
    };
  }, []);

  const earReady = earView.status?.kind === 'ready';
  const olderEarReady = olderEarView.status?.kind === 'ready';
  const brainReady = brainView.status?.kind === 'ready';
  // The host is told again whenever a choice or a download changes.
  useEffect(() => {
    let live = true;
    configureAsk(prefs, memory).then(
      (on) => {
        if (!live) return;
        setReady(on);
        setRefused(false);
        setNotKept(false);
        noteAskReady(on);
      },
      (error: unknown) => {
        if (!live) return;
        setReady({ voice: false, taps: false });
        setRefused(String(error).includes('E_SHORTCUT'));
        setNotKept(String(error).includes('E_IO'));
      },
    );
    return () => {
      live = false;
    };
  }, [prefs, memory, earReady, olderEarReady, brainReady, brain.id]);

  const update = (patch: Partial<AskPreferences>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    writeAskPreferences(next);
  };
  const updateStyle = (patch: Partial<WritingStyle>) => {
    const next = { ...style, ...patch };
    setStyle(next);
    writeStyle(next);
  };

  // Key names stay whole inside an Arabic sentence.
  const keys = isolate(formatShortcut(prefs.shortcut));
  const mac = onMac();
  const tapKey = isolate(tapKeyLabel(prefs.tapKey, mac, lang === 'ar' ? 'ar' : 'en'));
  const fallback = defaultBrainFor(memory);
  const once = ready ? oneTapDoes(prefs, ready) : null;
  const status =
    ready === null
      ? '…'
      : !prefs.enabled
        ? t('ask.settings.off')
        : once === 'speak'
          ? t('ask.settings.readySpeak', { tap: tapKey })
          : ready.taps && ready.voice
            ? t('ask.settings.readyAll', { tap: tapKey, keys })
            : ready.taps
              ? voice
                ? t('ask.settings.readyTapsNeedEar', { tap: tapKey })
                : t('ask.settings.readyTaps', { tap: tapKey })
              : ready.voice
                ? t('ask.settings.ready', { keys })
                : t('ask.settings.needsModel');
  return (
    <>
      {prefs.enabled && <AskSetup key={`${prefs.oneTap}-${String(prefs.taps)}`} />}
      <Toggle
        label={t('ask.settings.on')}
        hint={t('ask.settings.onHintTaps', { tap: tapKey })}
        checked={prefs.enabled}
        onChange={(enabled) => update({ enabled })}
      />
      <Toggle
        label={t('ask.settings.taps')}
        hint={t('ask.settings.tapsHint', { tap: tapKey })}
        checked={prefs.taps}
        onChange={(taps) => update({ taps })}
      />
      <Pick
        label={t('ask.settings.tapKey')}
        hint={t('ask.settings.tapKeyHint')}
        value={prefs.tapKey}
        options={TAP_KEYS.map((key) => ({
          value: key,
          label: tapKeyLabel(key, mac, lang === 'ar' ? 'ar' : 'en'),
        }))}
        onChange={(tapKey) => update({ tapKey })}
      />
      <Pick
        label={t('ask.settings.oneTap')}
        hint={t(voice ? 'ask.settings.oneTapHint' : 'ask.settings.oneTapHintTyped', {
          tap: tapKey,
        })}
        value={voice ? prefs.oneTap : prefs.oneTap === 'off' ? 'off' : 'type'}
        options={ONE_TAPS.filter((one) => voice || one !== 'speak').map((one) => ({
          value: one,
          label: t(`ask.settings.oneTap.${one}`),
        }))}
        onChange={(oneTap) => update({ oneTap })}
      />
      {voice && (
        <Toggle
          label={t('ask.settings.glow')}
          hint={t('ask.settings.glowHint')}
          checked={prefs.glow}
          onChange={(glow) => update({ glow })}
        />
      )}
      <Pick
        label={t('ask.settings.talkBack')}
        hint={t('ask.settings.talkBackHint', { tap: tapKey })}
        value={prefs.talkBack}
        options={TALK_BACKS.map((one) => ({
          value: one,
          label: t(`ask.settings.talkBack.${one}`),
        }))}
        onChange={(talkBack) => update({ talkBack })}
      />
      {naturalOffered && prefs.talkBack !== 'never' && <NaturalVoices onlyFirst />}
      <Toggle
        label={t('ask.settings.doForMe')}
        hint={t('ask.settings.doForMeHint')}
        checked={prefs.doForMe}
        onChange={(doForMe) => update({ doForMe })}
      />
      <Toggle
        label={t('ask.settings.web')}
        hint={t('ask.settings.webHint')}
        checked={prefs.web}
        onChange={(web) => update({ web })}
      />
      {bubble !== null && (
        <Toggle
          label={t('ask.settings.bubble')}
          hint={t('ask.settings.bubbleHint')}
          checked={bubble}
          onChange={(on) => {
            setBubble(on);
            void configurePresence({ bubble: on });
          }}
        />
      )}
      {access?.applies && prefs.enabled && (
        <>
          <h4 className="prefs-subhead">{t('ask.access.title')}</h4>
          <p className="tool-panel-note">{t('ask.access.note')}</p>
          {prefs.taps && (
            <ActionRow
              label={t('ask.access.input')}
              hint={t(access.input ? 'ask.access.allowed' : 'ask.access.inputHint', {
                tap: tapKey,
              })}
              action={t(access.input ? 'ask.access.open' : 'ask.access.allow')}
              onClick={() => void askAllow('input')}
            />
          )}
          <ActionRow
            label={t('ask.access.accessibility')}
            hint={t(access.accessibility ? 'ask.access.allowed' : 'ask.access.accessibilityHint')}
            action={t(access.accessibility ? 'ask.access.open' : 'ask.access.allow')}
            onClick={() => void askAllow('accessibility')}
          />
          {brain.sees && prefs.screen && (
            <ActionRow
              label={t('ask.access.screen')}
              hint={t(access.screen ? 'ask.access.allowed' : 'ask.access.screenHint')}
              action={t(access.screen ? 'ask.access.open' : 'ask.access.allow')}
              onClick={() => void askAllow('screen')}
            />
          )}
          {voice && (
            <ActionRow
              label={t('ask.access.microphone')}
              hint={t(
                access.microphone === 'allowed'
                  ? 'ask.access.allowed'
                  : 'ask.access.microphoneHint',
              )}
              action={t(access.microphone === 'ask' ? 'ask.access.allow' : 'ask.access.open')}
              onClick={() => void askAllow('microphone')}
            />
          )}
        </>
      )}
      {access && !access.applies && voice && prefs.enabled && access.microphone === 'denied' && (
        <ActionRow
          label={t('ask.access.microphone')}
          hint={t('ask.access.microphoneOffWindows')}
          action={t('ask.access.open')}
          onClick={() => void askAllow('microphone')}
        />
      )}
      <ActionRow
        label={t('ask.settings.practise')}
        hint={t('ask.settings.practiseHint')}
        action={t('ask.hint.practise')}
        onClick={() => openTourAt('ask', () => dispatch({ type: 'DIALOG', dialog: 'tour' }))}
      />
      {voice && (
        <Row label={t('ask.settings.keys')} hint={t('ask.settings.keysHint')}>
          <ShortcutField
            keys={prefs.shortcut}
            label={t('ask.settings.keys')}
            isDefault={prefs.shortcut === DEFAULT_SHORTCUT}
            conflictOf={() => null}
            onChange={(shortcut) => update({ shortcut })}
            onReset={() => update({ shortcut: DEFAULT_SHORTCUT })}
          />
        </Row>
      )}
      {refused && (
        <p className="prefs-alert" role="alert">
          {t('prefs.shortcutRefused')}
        </p>
      )}
      {notKept && (
        <p className="prefs-alert" role="alert">
          {t('prefs.notKept')}
        </p>
      )}
      <Pick
        label={t('ask.settings.brain')}
        hint={wentOut ? t('ask.settings.brainOut', { name: isolate(shortModelName(wentOut.name)) }) : t('ask.settings.brainHint')}
        value={prefs.brain && brain.id === prefs.brain ? prefs.brain : ''}
        options={[
          {
            value: '',
            label: t('ask.settings.brainAuto', { name: shortModelName(fallback.name) }),
          },
          ...brains.map((model) => ({
            value: model.id,
            label: t(model.sees ? 'ask.settings.brainSees' : 'ask.settings.brainLight', {
              name: shortModelName(model.name),
              size: formatBytes(modelBytes(model)),
              ram: model.ramGiB,
            }),
          })),
        ]}
        onChange={(value) => {
          // Chosen by its name: a model this computer could not carry gets another chance,
          // before the choice is drawn (what keeps it out is let go of at once).
          if (value) void forgiveModel(value);
          update({ brain: value || null });
        }}
      />
      {/* A model that does not see is read the window's words, so the switch is its too. */}
      <Toggle
        label={t('ask.settings.screen')}
        hint={t(brain.sees ? 'ask.settings.screenHint' : 'ask.settings.screenHintWords')}
        checked={prefs.screen}
        onChange={(screen) => update({ screen })}
      />
      <h4 className="prefs-subhead">{t('ask.settings.style')}</h4>
      <p className="tool-panel-note">{t('ask.settings.styleNote')}</p>
      <Row
        label={t('ask.settings.about')}
        hint={t('ask.settings.aboutHint')}
        htmlFor={aboutId}
        stacked
      >
        <textarea
          id={aboutId}
          className="text-input prefs-textarea"
          dir="auto"
          rows={3}
          maxLength={MAX_ABOUT}
          value={style.about}
          placeholder={t('ask.settings.aboutPlaceholder')}
          onChange={(event) => updateStyle({ about: event.target.value })}
        />
      </Row>
      <Row
        label={t('ask.settings.examples')}
        hint={t('ask.settings.examplesHint')}
        htmlFor={examplesId}
        stacked
      >
        <textarea
          id={examplesId}
          className="text-input prefs-textarea"
          dir="auto"
          rows={8}
          maxLength={MAX_EXAMPLES}
          value={style.examples}
          placeholder={t('ask.settings.examplesPlaceholder')}
          onChange={(event) => updateStyle({ examples: event.target.value })}
        />
      </Row>
      <AskMemory />
      <AskHistory />
      {voice && (
        <>
          <h4 className="prefs-subhead">{t('ask.settings.ear')}</h4>
          <DeviceSection view={earView} />
          {olderEarReady && (
            <>
              <p className="tool-panel-note">
                {t(earReady ? 'ask.settings.olderEarDone' : 'ask.settings.olderEar')}
              </p>
              <DeviceSection view={olderEarView} />
            </>
          )}
          {mics.length > 0 && (
            <Pick
              label={t('ask.settings.microphone')}
              hint={t('ask.settings.microphoneHint')}
              value={prefs.microphone ?? ''}
              options={[
                { value: '', label: t('ask.settings.microphone.system') },
                ...(prefs.microphone && !mics.some((mic) => mic.id === prefs.microphone)
                  ? [{ value: prefs.microphone, label: t('ask.settings.microphone.away') }]
                  : []),
                ...mics.map((mic) => ({ value: mic.id, label: mic.name })),
              ]}
              onChange={(id) => update({ microphone: id || null })}
            />
          )}
          <Row
            label={t('ask.settings.words')}
            hint={t('ask.settings.wordsHint')}
            htmlFor={wordsId}
            stacked
          >
            <textarea
              id={wordsId}
              className="text-input prefs-textarea"
              dir="auto"
              rows={4}
              value={wordsText}
              placeholder={t('ask.settings.wordsPlaceholder')}
              onChange={(event) => setWordsText(event.target.value)}
              onBlur={() => update({ words: parseWords(wordsText) })}
            />
          </Row>
        </>
      )}
      <h4 className="prefs-subhead">
        {t('ask.settings.brainModel', { name: shortModelName(brain.name) })}
      </h4>
      <DeviceSection view={brainView} />
      {quickModel() && (
        <>
          <h4 className="prefs-subhead">{t('ask.settings.quickModel')}</h4>
          <p className="tool-panel-note">{t('ask.settings.quickHint')}</p>
          <DeviceSection view={quickView} />
        </>
      )}
      <p className="tool-panel-note" role="status">
        {status}
      </p>
    </>
  );
}
