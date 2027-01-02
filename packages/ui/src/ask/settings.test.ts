import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEVICE_MODELS } from '../ai/device/models';
import {
  LEGACY_BRAINS,
  askReadiness,
  brainChoices,
  chosenBrain,
  DEFAULT_SHORTCUT,
  defaultBrainFor,
  earFor,
  earModels,
  followStruck,
  forgiveModel,
  loadStruck,
  missingAccess,
  oneTapDoes,
  parseWords,
  readAskPreferences,
  setStruck,
  struckBrains,
  struckToTell,
  tapKeyLabel,
  tooMuch,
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
  Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__');
  setStruck([]);
});

/**
 * The desktop host, as far as the models that are out go (`ai_health.rs`):
 * it holds the list, gives it, and lets go of one when asked. `calls` is
 * what it was asked, in order.
 */
function hostWith(out: string[]) {
  const calls: string[] = [];
  const invoke = async (cmd: string, args?: { model?: string }) => {
    calls.push(args?.model ? `${cmd} ${args.model}` : cmd);
    if (cmd === 'ai_struck') return [...out];
    if (cmd === 'ai_forgive') return void out.splice(0, out.length, ...out.filter((id) => id !== args?.model));
    throw new Error(`E_UNKNOWN ${cmd}`);
  };
  Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { configurable: true, value: { invoke, transformCallback: () => 0 } });
  return { calls, out };
}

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
      brain: 'qwen3.5-0.8b',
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

  it('offers Ask ZOOD\'s own models to decide, the ones that see first: never one that only hears, never an older one', () => {
    const ears = new Set(earModels().map((model) => model.id));
    expect(brainChoices().some((model) => ears.has(model.id))).toBe(false);
    // An older brain chosen changed nothing (the newer one in its place answered): it is not in the list.
    expect(brainChoices().map((model) => model.id)).toEqual(['qwen3.5-4b', 'qwen3.5-2b', 'qwen3.5-0.8b']);
    // One chosen before it left the list reads as none chosen: "For this computer".
    localStorage.setItem('warraq.ask', JSON.stringify({ brain: 'qwen2.5-1.5b' }));
    expect(readAskPreferences().brain).toBeNull();
    localStorage.setItem('warraq.ask', JSON.stringify({ brain: 'qwen3.5-2b' }));
    expect(readAskPreferences().brain).toBe('qwen3.5-2b');
  });

  it('gives a model another chance when the person chooses it by name, here and in the host', async () => {
    const chose = { enabled: true, brain: 'qwen3.5-4b', screen: true, shortcut: DEFAULT_SHORTCUT, ...TAPS };
    const host = hostWith(['qwen3.5-4b', 'qwen3-asr-1.7b']);
    await loadStruck();
    expect(chosenBrain(chose, 16).id).toBe('qwen3.5-2b');
    expect(struckBrains().map((model) => model.id)).toEqual(['qwen3.5-4b']);
    expect(struckToTell()).toEqual(['qwen3.5-4b', 'qwen3-asr-1.7b']);

    const forgiven = forgiveModel('qwen3.5-4b');
    // Before the host has answered: what is drawn next already has it back.
    expect(chosenBrain(chose, 16).id).toBe('qwen3.5-4b');
    expect(struckBrains()).toEqual([]);
    await forgiven;
    expect(host.calls).toEqual(['ai_struck', 'ai_forgive qwen3.5-4b']);
    // The ear that is out stays out: it was not the one chosen.
    expect(host.out).toEqual(['qwen3-asr-1.7b']);
    expect(earFor(16)?.id).toBe('qwen3-asr-0.6b');
    // If it goes out a second time, the island says so again.
    setStruck(['qwen3.5-4b', 'qwen3-asr-1.7b']);
    expect(struckToTell()).toEqual(['qwen3.5-4b']);
  });

  it('lets go of the lighter model that holds a chosen one back, and of nothing heavier', async () => {
    const chose = (brain: string) => ({ enabled: true, brain, screen: true, shortcut: DEFAULT_SHORTCUT, ...TAPS });
    // The 2B is out: the 4B, heavier, is held back with it.
    let host = hostWith(['qwen3.5-2b']);
    await loadStruck();
    expect(tooMuch(DEVICE_MODELS.find((model) => model.id === 'qwen3.5-4b')!)).toBe(true);
    expect(chosenBrain(chose('qwen3.5-4b'), 16).id).toBe('qwen3.5-0.8b');
    await forgiveModel('qwen3.5-4b');
    expect(host.out).toEqual([]);
    expect(chosenBrain(chose('qwen3.5-4b'), 16).id).toBe('qwen3.5-4b');

    // Both are out and the person chooses the 2B: the 4B stays out.
    host = hostWith(['qwen3.5-4b', 'qwen3.5-2b']);
    await loadStruck();
    await forgiveModel('qwen3.5-2b');
    expect(host.out).toEqual(['qwen3.5-4b']);
    expect(chosenBrain(chose('qwen3.5-2b'), 16).id).toBe('qwen3.5-2b');
    expect(defaultBrainFor(16).id).toBe('qwen3.5-2b');

    // An older brain that is out holds the newer 4B back, and cannot be chosen itself: choosing the 4B lets go of it.
    host = hostWith(['qwen3-vl-4b']);
    await loadStruck();
    expect(defaultBrainFor(16).id).toBe('qwen3.5-2b');
    await forgiveModel('qwen3.5-4b');
    expect(host.out).toEqual([]);
    expect(defaultBrainFor(16).id).toBe('qwen3.5-4b');

    // Nothing is out, or the name is not a model: the host is not asked.
    host = hostWith([]);
    await loadStruck();
    await forgiveModel('qwen3.5-4b');
    await forgiveModel('no-such-model');
    expect(host.calls).toEqual(['ai_struck']);
  });

  it('reads which models are out again when another window gave one another chance', async () => {
    const host = hostWith(['qwen3.5-4b']);
    const listeners: Array<(event: StorageEvent) => void> = [];
    vi.stubGlobal('addEventListener', (kind: string, heard: (event: StorageEvent) => void) => kind === 'storage' && listeners.push(heard));
    vi.stubGlobal('removeEventListener', (_kind: string, heard: (event: StorageEvent) => void) => listeners.splice(listeners.indexOf(heard), 1));
    try {
      const stop = followStruck();
      await vi.waitFor(() => expect(defaultBrainFor(16).id).toBe('qwen3.5-2b'));
      // Settings, in the main window, lets go of it: the host first, then the word to the other windows.
      host.out.length = 0;
      for (const heard of listeners) heard({ key: 'warraq.ask' } as StorageEvent);
      await Promise.resolve();
      // What an earlier test stored may reach the host meanwhile (`page_keep`): not this test's matter.
      const asked = () => host.calls.filter((one) => one !== 'page_keep');
      expect(asked()).toEqual(['ai_struck']);
      for (const heard of listeners) heard({ key: 'warraq.ask.struckChanged' } as StorageEvent);
      await vi.waitFor(() => expect(defaultBrainFor(16).id).toBe('qwen3.5-4b'));
      expect(asked()).toEqual(['ai_struck', 'ai_struck']);
      stop();
      expect(listeners).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says to the other windows that a model has another chance only once the host has let go of it', async () => {
    const order: string[] = [];
    const items = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (name: string) => items.get(name) ?? null,
        setItem: (name: string, value: string) => {
          if (name === 'warraq.ask.struckChanged') order.push('said');
          items.set(name, value);
        },
        removeItem: (name: string) => void items.delete(name),
      },
    });
    Object.defineProperty(globalThis, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {
        transformCallback: () => 0,
        invoke: async (cmd: string) => {
          await Promise.resolve();
          order.push(cmd);
          return cmd === 'ai_struck' ? ['qwen3.5-4b'] : null;
        },
      },
    });
    await loadStruck();
    await forgiveModel('qwen3.5-4b');
    expect(order).toEqual(['ai_struck', 'ai_forgive', 'said']);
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

  it('keeps the keys and the microphone working with the older brain while the newer one comes down', async () => {
    // Right after an update: the older brain and the ear are here, the newer brain is not.
    const here = new Set(['qwen2.5-1.5b', 'qwen3-asr-0.6b']);
    const invoke = async (cmd: string, args?: { id?: string }) => {
      if (cmd === 'ai_model_status') return { state: here.has(args?.id ?? '') ? 'ready' : 'missing' };
      throw new Error(`E_UNKNOWN ${cmd}`);
    };
    Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { configurable: true, value: { invoke, transformCallback: () => 0 } });
    const prefs = readAskPreferences();
    expect(await askReadiness(prefs, 16)).toEqual({ voice: true, taps: true });
    expect(oneTapDoes(prefs, await askReadiness(prefs, 16))).toBe('speak');
    // With no brain at all, nothing is promised.
    here.delete('qwen2.5-1.5b');
    expect(await askReadiness(prefs, 16)).toEqual({ voice: false, taps: false });
  });
});
