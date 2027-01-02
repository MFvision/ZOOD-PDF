import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFailures } from './failures';

/**
 * The sweep of 2026-12-21, "silent failures": each place where an error was
 * swallowed on something the person did or the app keeps for them, with the
 * desktop host stubbed to fail. Every test here fails on the code as it was
 * (the error went into `.catch(() => undefined)` and nothing was shown).
 */

type Invoke = (cmd: string, args?: unknown) => Promise<unknown>;

/** The desktop host, with the commands in `failing` refusing. */
function host(failing: Record<string, string>, answers: Record<string, unknown> = {}) {
  const calls: { cmd: string; args: unknown }[] = [];
  const invoke: Invoke = (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd in failing) return Promise.reject(new Error(failing[cmd]));
    return Promise.resolve(answers[cmd] ?? null);
  };
  (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1 };
  return { calls, failing, count: (cmd: string) => calls.filter((call) => call.cmd === cmd).length };
}

/** Lets the quiet retries' waits pass. */
const settle = () => vi.runAllTimersAsync();

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  // The store is a module of its own instance per test (resetModules).
  (await import('./failures')).clearFailures();
  clearFailures();
  delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (globalThis as { localStorage?: unknown }).localStorage;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The failures as the modules under test see them (they are re-imported for each test). */
const told = async () => (await import('./failures')).currentFailures().map((one) => one.kind);

describe('the session (the tabs that come back)', () => {
  const session = { tabs: [{ path: '/docs/a.pdf', page: 1 }], groups: [], active: 0 };

  it('a save that fails is tried again, then said, and answers "not kept"', async () => {
    const desk = host({ session_save: 'E_IO: disk full' });
    const { saveSession } = await import('./host-tauri');
    const saving = saveSession(session);
    await settle();
    expect(await saving).toBe(false);
    expect(desk.count('session_save')).toBe(3);
    expect(await told()).toEqual(['sessionSave']);
  });

  it('a save that works after one failure says nothing; a later good save takes the notice back', async () => {
    const desk = host({ session_save: 'E_IO: busy' });
    const { saveSession } = await import('./host-tauri');
    const first = saveSession(session);
    await settle();
    await first;
    expect(await told()).toEqual(['sessionSave']);
    delete desk.failing.session_save;
    const second = saveSession(session);
    await settle();
    expect(await second).toBe(true);
    expect(await told()).toEqual([]);
  });

  it('tabs that cannot be read are said, not shown as "nothing was open"', async () => {
    host({ session_load: 'E_IO: session.json: Access is denied. (os error 5)' });
    const { loadSession } = await import('./host-tauri');
    const loading = loadSession();
    await settle();
    expect(await loading).toBeNull();
    expect(await told()).toEqual(['sessionRead']);
  });
});

describe('recent files', () => {
  it('a place that could not be remembered is said; a refusal by design is not', async () => {
    const desk = host({ recent_remember: 'E_IO: recent-paths.json: disk full' });
    const { rememberRecentPath } = await import('./host-tauri');
    rememberRecentPath('a.pdf', '/docs/a.pdf');
    await settle();
    expect(await told()).toEqual(['recentPlace']);
    (await import('./failures')).clearFailures();
    desk.failing.recent_remember = 'E_SCOPE: /etc/passwd was not chosen by the person';
    rememberRecentPath('b.pdf', '/etc/passwd');
    await settle();
    expect(await told()).toEqual([]);
  });

  it('a recent file that cannot be read rejects with the reason, for the caller to say', async () => {
    host({ read_file: 'E_IO: Access is denied. (os error 5)' }, { recent_path: '/docs/a.pdf' });
    const { openRecentFile, openFailureOf } = await import('./host-tauri');
    const error = await openRecentFile('a.pdf').catch((e: unknown) => e);
    expect(openFailureOf(error)).toBe('unread');
  });

  it("the Library's kept folders: a failed write is said", async () => {
    host({ library_places_remember: 'E_IO: disk full' });
    const { rememberLibraryPlaces } = await import('./host-tauri');
    rememberLibraryPlaces(['/docs']);
    await settle();
    expect(await told()).toEqual(['libraryKeep']);
  });
});

describe('unsaved work and the host', () => {
  it('unsaved work the host was not told about is said, and told again at the next change', async () => {
    const desk = host({ unsaved_report: 'E_STATE: lock poisoned' });
    const { reportUnsaved } = await import('../updates/unsaved');
    reportUnsaved(2);
    await settle();
    expect(await told()).toEqual(['quitGuard']);
    // The same number again is sent again, since the host never got it.
    delete desk.failing.unsaved_report;
    reportUnsaved(2);
    await settle();
    expect(desk.count('unsaved_report')).toBe(4);
    expect(await told()).toEqual([]);
  });

  it('nothing unsaved: a failed report needs no words', async () => {
    host({ unsaved_report: 'E_STATE' });
    const { reportUnsaved } = await import('../updates/unsaved');
    reportUnsaved(3);
    await settle();
    (await import('./failures')).clearFailures();
    reportUnsaved(0);
    await settle();
    expect(await told()).toEqual([]);
  });
});

describe('settings the host keeps', () => {
  // As 0.4.45 shipped it: a switch the host cannot store is not turned, and
  // the host says so (`E_IO`). The caller hears it and says `prefs.notKept`
  // (`RemotePanel`, `twinError`); it is never taken for "done".
  it('"Keep the remote ready" that could not be stored reaches the panel as a refusal', async () => {
    host({ remote_keep_ready: 'E_IO: disk full' });
    const { setKeepReady } = await import('../remote/host');
    await expect(setKeepReady(true)).rejects.toThrow('E_IO');
  });

  it('a second computer whose pairing could not be stored is said in the card\'s own words', async () => {
    host({ twin_set: 'E_IO: disk full' });
    const { setTwin, twinError } = await import('../remote/twin');
    const refused = await setTwin({ on: true }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(refused)).toContain('E_IO');
    expect(twinError(String(refused))).toBe('prefs.notKept');
  });

  it('a link or mail app that cannot be opened is said', async () => {
    host({ open_url: 'E_OPEN: no app is set for mail' });
    const { openMail } = await import('../settings/about');
    openMail('mailto:someone@example.com');
    await settle();
    expect(await told()).toEqual(['linkOpen']);
  });
});

describe('the ZOOD bubble (kept by the desktop)', () => {
  it('a bubble the desktop could not keep is said; one it kept takes the notice back', async () => {
    const desk = host({ presence_configure: 'E_IO: disk full' }, { presence_configure: { bubble: true, lang: 'ar' } });
    const { configurePresence } = await import('../ask/presence');
    expect(await configurePresence({ bubble: true })).toBeNull();
    expect(await told()).toEqual(['settingKept']);
    delete desk.failing.presence_configure;
    expect(await configurePresence({ bubble: true })).toEqual({ bubble: true, lang: 'ar' });
    expect(await told()).toEqual([]);
  });

  it('the tray not hearing the language is only logged: the app keeps the language itself', async () => {
    host({ presence_configure: 'E_IO: disk full' });
    const { configurePresence } = await import('../ask/presence');
    expect(await configurePresence({ lang: 'en' })).toBeNull();
    expect(await told()).toEqual([]);
  });
});

describe('settings in this window', () => {
  function storage(initial: Record<string, string> = {}, full = false) {
    const kept = new Map(Object.entries(initial));
    const self = {
      full,
      kept,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (self.full) throw new Error('QuotaExceededError');
        kept.set(key, value);
      },
      removeItem: (key: string) => void kept.delete(key),
    };
    (globalThis as { localStorage?: unknown }).localStorage = self;
    return self;
  }

  it('a setting that cannot be stored is said once, and taken back when storing works', async () => {
    const store = storage({}, true);
    const { writeJson } = await import('../state/preferences');
    writeJson('warraq.settings', { a: 1 });
    writeJson('warraq.settings', { a: 2 });
    expect(await told()).toEqual(['settingKept']);
    (await import('./failures')).clearFailure('settingKept');
    // Dismissed, and still failing: not said again at every change.
    writeJson('warraq.settings', { a: 3 });
    expect(await told()).toEqual([]);
    store.full = false;
    writeJson('warraq.settings', { a: 4 });
    writeJson('warraq.settings', { a: 5 });
    expect(await told()).toEqual([]);
  });

  it('stored settings that cannot be read are kept aside before the defaults replace them', async () => {
    const damaged = '{"pageLayout":"two","userName":"Sample Pers';
    const store = storage({ 'warraq.settings': damaged });
    const { readJson, writeJson, damagedKey } = await import('../state/preferences');
    expect(readJson('warraq.settings', {})).toEqual({});
    writeJson('warraq.settings', { pageLayout: 'continuous' });
    expect(store.kept.get(damagedKey('warraq.settings'))).toBe(damaged);
  });

  it('one invalid setting falls back alone: the rest are kept as they were', async () => {
    storage();
    const { sanitizeSettings, DEFAULT_SETTINGS } = await import('../state/settings');
    const read = sanitizeSettings({ pageLayout: 'two', userName: 'Sample Person', autosaveMinutes: 'often', versions: 20, nightReading: 42 });
    expect(read.pageLayout).toBe('two');
    expect(read.userName).toBe('Sample Person');
    expect(read.versions).toBe(20);
    expect(read.autosaveMinutes).toBe(DEFAULT_SETTINGS.autosaveMinutes);
    expect(read.nightReading).toBe(DEFAULT_SETTINGS.nightReading);
  });
});
