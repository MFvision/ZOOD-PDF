import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFailure, clearFailures, currentFailures, onFailures, onlyLogged, orReport, quietly, reportFailure } from './failures';

beforeEach(() => {
  clearFailures();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reportFailure', () => {
  it('shows the words for what failed, logs the reason, and never the reason on screen', () => {
    const seen = vi.fn();
    const stop = onFailures(seen);
    reportFailure('autosave', new Error('E_STORAGE: QuotaExceededError'));
    expect(currentFailures().map((one) => one.key)).toEqual(['failure.autosave']);
    expect(JSON.stringify(currentFailures())).not.toContain('Quota');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('QuotaExceededError'));
    expect(seen).toHaveBeenCalledTimes(1);
    stop();
  });

  it('the same failure is one notice, renewed; different ones stack, the newest three', () => {
    reportFailure('autosave');
    const first = currentFailures()[0]!.nonce;
    reportFailure('autosave');
    expect(currentFailures()).toHaveLength(1);
    expect(currentFailures()[0]!.nonce).toBeGreaterThan(first);
    reportFailure('sessionSave');
    reportFailure('fileSave');
    reportFailure('chatKeep');
    expect(currentFailures().map((one) => one.kind)).toEqual(['sessionSave', 'fileSave', 'chatKeep']);
  });

  it('goes when dismissed or when the thing then works', () => {
    reportFailure('fileSave');
    clearFailure('fileSave');
    expect(currentFailures()).toEqual([]);
  });
});

describe('quietly', () => {
  it('tries again after a failure and says nothing when it then works', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const work = quietly(async () => {
      calls += 1;
      if (calls < 3) throw new Error('busy');
      return 'kept';
    });
    await vi.runAllTimersAsync();
    await expect(work).resolves.toBe('kept');
    expect(calls).toBe(3);
  });

  it('gives the last error when it keeps failing', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const work = quietly(async () => {
      calls += 1;
      throw new Error(`refused ${calls}`);
    }).catch((error: unknown) => String(error));
    await vi.runAllTimersAsync();
    expect(await work).toContain('refused 3');
  });
});

describe('orReport', () => {
  it('reports what fails, clears it when the same thing works, and never rejects', async () => {
    await expect(orReport('versionKeep', () => Promise.reject(new Error('full')))).resolves.toBeUndefined();
    expect(currentFailures().map((one) => one.kind)).toEqual(['versionKeep']);
    await expect(orReport('versionKeep', async () => 7)).resolves.toBe(7);
    expect(currentFailures()).toEqual([]);
  });
});

describe('onlyLogged', () => {
  it('writes the failure to the log and shows nothing', async () => {
    await Promise.reject(new Error('gone')).catch(onlyLogged('closing a handle'));
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('closing a handle: gone'));
    expect(currentFailures()).toEqual([]);
  });
});
