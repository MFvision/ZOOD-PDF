import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEVICE_MODELS } from '../ai/device/models';
import {
  LEGACY_BRAINS,
  brainChoices,
  chosenBrain,
  DEFAULT_SHORTCUT,
  defaultBrainFor,
  earFor,
  earModels,
  missingAccess,
  oneTapDoes,
  parseWords,
  readAskPreferences,
  setStruck,
  struckToTell,
  tapKeyLabel,
  writeAskPreferences,
} from './settings';
import type { AskPreferences } from './settings';

const TAPS = { taps: true, tapKey: 'right-main', oneTap: 'speak', glow: true, talkBack: 'spoken', doForMe: true, web: true, words: [] as string[], microphone: null as string | null } as const;

/** A `localStorage` for the node test environment. */
beforeEach(() => {
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (name: string) => items.get(name) ?? null,
      setItem: (name: string, value: string) => void items.set(name, value),
      removeItem: (name: string) => void items.delete(name),
    },
  });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, 'localStorage');
  setStruck([]);
});

describe('Ask ZOOD settings', () => {
  it('starts on, with its default keys, the screen allowed and the model chosen by memory', () => {
    expect(readAskPreferences()).toEqual({
      enabled: true,
      brain: null,
      screen: true,
      shortcut: DEFAULT_SHORTCUT,
      ...TAPS,
    });
  });

  it('keeps a choice, and forgets a model the catalogue no longer has', () => {
    const mine: AskPreferences = {
      enabled: false,
      brain: 'qwen2.5-0.5b',
      screen: false,
      shortcut: 'Mod+Alt+K',
      taps: false,
      tapKey: 'right-alt',
      oneTap: 'type',
      glow: false,
      talkBack: 'never',
      doForMe: false,
      web: false,
      words: ['Hostinger', 'الغماس'],
      microphone: 'wasapi:{0.0.1.00000000}.{abc}',
    };
    writeAskPreferences(mine);
    expect(readAskPreferences()).toEqual(mine);
    writeAskPreferences({
      ...mine,
      enabled: true,
      brain: 'gone-model',
      shortcut: '',
      tapKey: 'caps' as never,
    });
    expect(readAskPreferences()).toMatchObject({
      brain: null,
      shortcut: DEFAULT_SHORTCUT,
      tapKey: 'right-main',
    });
  });

  it('thinks with Qwen3.5 by the memory: the 4B from 12 GB, the 2B from 8 GB, the 0.8B below', () => {
    expect(defaultBrainFor(16).id).toBe('qwen3.5-4b');
    expect(defaultBrainFor(12).id).toBe('qwen3.5-4b');
    expect(defaultBrainFor(8).id).toBe('qwen3.5-2b');
    expect(defaultBrainFor(null).id).toBe('qwen3.5-2b');
    expect(defaultBrainFor(4).id).toBe('qwen3.5-0.8b');
    expect(defaultBrainFor(16).sees).toBe(true);
    expect(defaultBrainFor(8).sees).toBe(true);
    expect(
      chosenBrain(
        { enabled: true, brain: 'qwen3.5-0.8b', screen: true, shortcut: DEFAULT_SHORTCUT, ...TAPS },
        64,
      ).id,
    ).toBe('qwen3.5-0.8b');
  });

  it('never thinks with a model bigger than the computer, even when it was chosen', () => {
    // The 4B model chosen on an 8 GB MacBook Air froze the whole Mac (2026-10-31).
    const big = { enabled: true, brain: 'qwen3.5-4b', screen: true, shortcut: DEFAULT_SHORTCUT, ...TAPS };
    expect(chosenBrain(big, 8).id).toBe('qwen3.5-2b');
    expect(chosenBrain(big, 16).id).toBe('qwen3.5-4b');
    expect(chosenBrain(big, null).id).not.toBe('');
  });

  it('gives way to the lighter model when this computer could not carry the larger one', () => {
    // Twice the computer was restarted while the 4B was working (`ai_health.rs`).
    const chose = { enabled: true, brain: 'qwen3.5-4b', screen: true, shortcut: DEFAULT_SHORTCUT, ...TAPS };
    setStruck(['qwen3.5-4b']);
    expect(defaultBrainFor(16).id).toBe('qwen3.5-2b');
    expect(chosenBrain(chose, 16).id).toBe('qwen3.5-2b');
    // Nor the older brain of the same weight, which would freeze it the same way.
    expect(chosenBrain({ ...chose, brain: 'qwen3-vl-4b' }, 16).id).toBe('qwen3.5-2b');
    // The lighter one is not blamed, and the lightest stays whatever happened.
    expect(defaultBrainFor(8).id).toBe('qwen3.5-2b');
    setStruck(['qwen3.5-4b', 'qwen3.5-2b', 'qwen3.5-0.8b']);
    expect(defaultBrainFor(16).id).toBe('qwen3.5-0.8b');
    // The ear gives way by itself too, and only the ear.
    setStruck(['qwen3-asr-1.7b']);
    expect(earFor(16)?.id).toBe('qwen3-asr-0.6b');
    expect(defaultBrainFor(16).id).toBe('qwen3.5-4b');
    // Chosen again in Settings: back.
    setStruck([]);
    expect(chosenBrain(chose, 16).id).toBe('qwen3.5-4b');
  });

  it('tells the person once about a model that is out', () => {
    setStruck(['qwen3.5-4b']);
    expect(struckToTell()).toEqual(['qwen3.5-4b']);
    expect(struckToTell()).toEqual([]);
    setStruck(['qwen3.5-4b', 'qwen3-asr-1.7b']);
    expect(struckToTell()).toEqual(['qwen3-asr-1.7b']);
  });

  it('moves a person who chose an older brain to the newer one in its place', () => {
    const old = { enabled: true, brain: 'qwen3-vl-4b', screen: true, shortcut: DEFAULT_SHORTCUT, ...TAPS };
    expect(chosenBrain(old, 16).id).toBe('qwen3.5-4b');
    expect(chosenBrain({ ...old, brain: 'qwen2.5-1.5b' }, 8).id).toBe('qwen3.5-2b');
    for (const [from, to] of Object.entries(LEGACY_BRAINS)) {
      expect(DEVICE_MODELS.some((model) => model.id === from), from).toBe(true);
      expect(DEVICE_MODELS.find((model) => model.id === to)?.thinks, to).toBe(true);
    }
  });

  it('never offers a model that only hears as the one that decides', () => {
    const ears = new Set(earModels().map((model) => model.id));
    expect(brainChoices().some((model) => ears.has(model.id))).toBe(false);
    expect(brainChoices().map((model) => model.id)).toContain('qwen2.5-1.5b');
  });

  it('hears with the larger ear where the memory allows, the small one otherwise', () => {
    expect(earFor(16)?.id).toBe('qwen3-asr-1.7b');
    expect(earFor(8)?.id).toBe('qwen3-asr-1.7b');
    expect(earFor(4)?.id).toBe('qwen3-asr-0.6b');
    expect(earFor(null)?.id).toBe('qwen3-asr-0.6b');
  });

  it('reads the person\'s words one a line, each once, bounded', () => {
    expect(parseWords(' Hostinger \nالغماس، ZOOD,\n\nhostinger')).toEqual(['Hostinger', 'الغماس', 'ZOOD']);
    expect(parseWords('x'.repeat(61))).toEqual([]);
    expect(parseWords(Array.from({ length: 300 }, (_, i) => `w${i}`).join('\n'))).toHaveLength(200);
    localStorage.setItem('warraq.ask', JSON.stringify({ words: ['ZOOD', 7, ''] }));
    expect(readAskPreferences().words).toEqual(['ZOOD']);
    localStorage.setItem('warraq.ask', JSON.stringify({ words: 'ZOOD' }));
    expect(readAskPreferences().words).toEqual([]);
  });

  it('turns one tap that only typed, or did nothing, into the new choice', () => {
    localStorage.setItem('warraq.ask', JSON.stringify({ tapToType: false }));
    expect(readAskPreferences().oneTap).toBe('off');
    localStorage.setItem('warraq.ask', JSON.stringify({ tapToType: true }));
    expect(readAskPreferences().oneTap).toBe('speak');
    localStorage.setItem('warraq.ask', JSON.stringify({ oneTap: 'shout' }));
    expect(readAskPreferences().oneTap).toBe('speak');
  });

  it('listens on one tap only once it can hear, and types until then', () => {
    const prefs = readAskPreferences();
    expect(oneTapDoes(prefs, { voice: true, taps: true })).toBe('speak');
    expect(oneTapDoes(prefs, { voice: false, taps: true })).toBe('type');
    expect(oneTapDoes(prefs, { voice: true, taps: false })).toBeNull();
    expect(oneTapDoes({ ...prefs, oneTap: 'type' }, { voice: true, taps: true })).toBe('type');
    expect(oneTapDoes({ ...prefs, oneTap: 'off' }, { voice: true, taps: true })).toBeNull();
  });

  it('asks a Mac for Input Monitoring and Accessibility, and Windows for nothing but a switched-off microphone', () => {
    const prefs = readAskPreferences();
    const mac = { applies: true, accessibility: false, screen: false, microphone: 'allowed', input: false } as const;
    expect(missingAccess(mac, prefs, true)).toEqual(['input', 'accessibility', 'screen']);
    expect(missingAccess({ ...mac, input: true, accessibility: true, screen: true }, prefs, true)).toEqual([]);
    expect(missingAccess(mac, { ...prefs, taps: false, screen: false }, true)).toEqual(['accessibility']);
    const windows = { applies: false, accessibility: true, screen: true, microphone: 'allowed', input: true } as const;
    expect(missingAccess(windows, prefs, true)).toEqual([]);
    expect(missingAccess(null, prefs, true)).toEqual([]);
  });

  it('names the tap key as each computer has it', () => {
    expect(tapKeyLabel('right-main', false, 'en')).toBe('Right Ctrl');
    expect(tapKeyLabel('right-main', true, 'en')).toBe('Right Command ⌘');
    expect(tapKeyLabel('right-alt', false, 'ar')).toBe('Alt الأيمن');
  });
});
