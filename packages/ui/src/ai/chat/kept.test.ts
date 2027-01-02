import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFailures, currentFailures } from '../../core/failures';
import type * as SettingsModule from '../../state/settings';

/**
 * Settings › AI › Keep chat history: a conversation that could not be kept,
 * or read back, used to vanish with no word, and one that could not be read
 * was written over by the first new answer.
 */

const saved = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  failPut: false,
  failGet: false,
  puts: 0,
}));

vi.mock('./saved', () => ({
  savedChats: {
    get: async (key: string) => {
      if (saved.failGet) throw new Error('E_STORAGE: read failed');
      return saved.rows.get(key) ?? null;
    },
    put: async (key: string, value: unknown) => {
      if (saved.failPut) throw new Error('QuotaExceededError');
      saved.puts += 1;
      saved.rows.set(key, value);
    },
    delete: async (key: string) => void saved.rows.delete(key),
    clear: async () => saved.rows.clear(),
  },
}));

vi.mock('../../state/settings', async (original) => {
  const real = await original<typeof SettingsModule>();
  return { ...real, getSettings: () => ({ ...real.getSettings(), keepChats: true }) };
});

const { bindChat, conversationOf, noteDone, resetChats } = await import('./store');

const kinds = () => currentFailures().map((one) => one.kind);

beforeEach(() => {
  vi.useFakeTimers();
  saved.rows.clear();
  saved.failPut = false;
  saved.failGet = false;
  saved.puts = 0;
  resetChats();
  clearFailures();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('kept chats', () => {
  it('a conversation is kept under its file', async () => {
    await bindChat(1, 'file-a');
    noteDone(1, 'rotate page 2', { kind: 'done' } as never);
    await vi.runAllTimersAsync();
    expect(saved.rows.has('file-a')).toBe(true);
    expect(kinds()).toEqual([]);
  });

  it('a conversation that could not be kept is said', async () => {
    await bindChat(2, 'file-b');
    saved.failPut = true;
    noteDone(2, 'rotate page 2', { kind: 'done' } as never);
    await vi.runAllTimersAsync();
    expect(kinds()).toEqual(['chatKeep']);
    // The next one that is kept takes the notice back.
    saved.failPut = false;
    noteDone(2, 'and page 3', { kind: 'done' } as never);
    await vi.runAllTimersAsync();
    expect(kinds()).toEqual([]);
  });

  it('a kept conversation that cannot be read is said, and nothing is written over it', async () => {
    const earlier = [{ id: 1, role: 'user', text: 'what is the notice period?' }];
    saved.rows.set('file-c', earlier);
    saved.failGet = true;
    const binding = bindChat(3, 'file-c');
    await vi.runAllTimersAsync();
    await binding;
    expect(kinds()).toEqual(['chatRead']);
    expect(conversationOf(3).turns).toEqual([]);
    noteDone(3, 'a new question', { kind: 'done' } as never);
    await vi.runAllTimersAsync();
    expect(saved.puts).toBe(0);
    expect(saved.rows.get('file-c')).toBe(earlier);
  });
});
