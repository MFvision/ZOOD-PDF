import { afterEach, describe, expect, it } from 'vitest';
import { setStruck } from '../../ask/settings';
import { modelForThisComputer } from './useDeviceModel';

/** The desktop host with these models downloaded. */
function desktopWith(...here: string[]): void {
  const invoke = async (cmd: string, args?: { id?: string }) => {
    if (cmd === 'ai_model_status') return { state: here.includes(args?.id ?? '') ? 'ready' : 'missing' };
    throw new Error(`E_UNKNOWN ${cmd}`);
  };
  Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { configurable: true, value: { invoke, transformCallback: () => 0 } });
}

const used = async (memory: number | null) => (await modelForThisComputer(memory)).id;

/**
 * The AI tool kept to Qwen2.5 1.5B after Ask ZOOD had moved to Qwen3.5. Run
 * on a two-page Arabic policy, the 1.5B turned a rule round (days not used
 * "may be carried over") and left the second page out; on an English
 * contract it said VAT was included where the contract says it is not
 * (docs/local-ai.md, "Summaries, measured").
 */
describe('the model the AI tool answers with, until one is chosen', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__');
    setStruck([]);
  });

  it('is the one Ask ZOOD has already put on this computer, not a weaker one still to download', async () => {
    desktopWith('qwen3.5-2b');
    expect(await used(8)).toBe('qwen3.5-2b');
    desktopWith('qwen3.5-4b');
    expect(await used(16)).toBe('qwen3.5-4b');
    // Both the old and the new are here after an update: the new one.
    desktopWith('qwen2.5-1.5b', 'qwen3.5-4b');
    expect(await used(16)).toBe('qwen3.5-4b');
  });

  it('is the best one downloaded, so that an update never takes the AI tool away', async () => {
    desktopWith('qwen2.5-1.5b');
    expect(await used(16)).toBe('qwen2.5-1.5b');
    expect(await used(null)).toBe('qwen2.5-1.5b');
    desktopWith('qwen2.5-0.5b');
    expect(await used(4)).toBe('qwen2.5-0.5b');
    desktopWith('qwen2.5-1.5b', 'qwen3.5-2b');
    expect(await used(16)).toBe('qwen3.5-2b');
  });

  it('with none downloaded, is the one this computer has the memory for', async () => {
    desktopWith();
    expect(await used(16)).toBe('qwen3.5-4b');
    expect(await used(8)).toBe('qwen3.5-2b');
    expect(await used(4)).toBe('qwen3.5-0.8b');
    // Never one this computer could not carry before.
    setStruck(['qwen3.5-4b']);
    expect(await used(16)).toBe('qwen3.5-2b');
  });

  it('stays the small one in a browser', async () => {
    expect(await used(16)).toBe('qwen2.5-0.5b');
  });
});
