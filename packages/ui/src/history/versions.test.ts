import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptRecovery, clearRecovery, clearVersions, digestOf, fileKey, forgetKept, keepRecovery, keepUnsaved, keepVersion, keptOf, listVersions, noteSaved, onCopiesGone, pendingRecoveries, recoveryKey, savesOf } from './versions';

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
let tab = 0;
const names = async (key: string) => (await listVersions(key)).length;

beforeEach(async () => {
  tab += 10;
  await clearVersions();
  await clearRecovery();
});

describe('versions of a file something was redacted in', () => {
  it('all go, and another file keeps its own', async () => {
    const [mine, other] = [{ tab, name: 'a.pdf', path: '/me/a.pdf' }, { tab: tab + 1, name: 'a.pdf copy.pdf', path: '/me/a.pdf copy.pdf' }];
    await keepVersion({ ...mine, saved: bytes('with the word') }, bytes('2'));
    await keepVersion({ ...other, saved: bytes('another file') }, bytes('3'));
    await forgetKept({ ...mine, saved: bytes('2') });
    expect(await names(fileKey(mine.name, mine.path))).toBe(0);
    expect(await names(fileKey(other.name, other.path))).toBe(1);
  });

  it('one still being kept when they are deleted is deleted too', async () => {
    const keeping = keepVersion({ tab, name: 'b.pdf', saved: bytes('with the word') }, bytes('2'));
    await forgetKept({ tab, name: 'b.pdf', saved: bytes('2') });
    await keeping;
    expect(await names('b.pdf')).toBe(0);
  });
});

describe('two files of one name, in a browser', () => {
  /** One file saved twice in tab `of`: `a` became `b`, and `b` became `c`. */
  async function savedTwice(of: number, [a, b, c]: [string, string, string]) {
    await keepVersion({ tab: of, name: 'c.pdf', saved: bytes(a) }, bytes(b));
    vi.setSystemTime(Date.now() + 5);
    await keepVersion({ tab: of, name: 'c.pdf', saved: bytes(b) }, bytes(c));
    vi.setSystemTime(Date.now() + 5);
  }
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));

  it('each loses its own versions alone, also when it is opened again later', async () => {
    await savedTwice(tab, ['a1', 'a2', 'a3']);
    await savedTwice(tab + 1, ['b1', 'b2', 'b3']);
    expect(await names('c.pdf')).toBe(4);
    // Opened again, in a tab that knows nothing of it.
    const again = { tab: tab + 2, name: 'c.pdf', saved: bytes('a3') };
    expect(await keptOf(again)).toMatchObject({ otherVersions: 2 });
    await forgetKept(again);
    expect(await names('c.pdf')).toBe(2);
    expect((await keptOf({ tab: tab + 3, name: 'c.pdf', saved: bytes('b3') })).versions).toHaveLength(2);
  });

  it('one kept before ZOOD wrote whose it is stays, and is counted', async () => {
    const digest = vi.spyOn(crypto, 'subtle', 'get').mockReturnValue(undefined as unknown as SubtleCrypto);
    await savedTwice(tab, ['a1', 'a2', 'a3']);
    digest.mockRestore();
    const file = { tab: tab + 1, name: 'c.pdf', saved: bytes('a3') };
    await forgetKept(file);
    expect(await keptOf(file)).toMatchObject({ versions: [], otherVersions: 2 });
  });

  it('a version deleted by hand in between does not hide the older one in the tab that saved it', async () => {
    await savedTwice(tab, ['a1', 'a2', 'a3']);
    const [newest] = await listVersions('c.pdf');
    await (await import('./versions')).deleteVersion(newest!.key);
    await forgetKept({ tab, name: 'c.pdf', saved: bytes('a3') });
    expect(await names('c.pdf')).toBe(0);
  });
});

describe('copies for after a crash', () => {
  const gone = 'gone:1';
  const keptNames = async () => (await pendingRecoveries()).map((one) => one.tab);

  it('say that something was taken out', async () => {
    await keepRecovery('run:1', { name: 'c.pdf', bytes: bytes('c'), takenOut: true });
    await keepRecovery('run:2', { name: 'd.pdf', bytes: bytes('d') });
    const found = await pendingRecoveries();
    expect(found.map((one) => [one.name, one.takenOut]).sort()).toEqual([['c.pdf', true], ['d.pdf', undefined]]);
  });

  /** Where nothing tells which windows are open, only what is older than this one counts as left behind. */
  const leftBehind = async (key: string, copy: Parameters<typeof keepRecovery>[1]) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() - 3_600_000);
    await keepRecovery(key, copy);
    vi.useRealTimers();
  };

  it('go with the save of the same file, and the offer of them too; another file’s stays', async () => {
    await leftBehind(gone, { name: 'a.pdf', bytes: bytes('old work'), path: '/me/a.pdf' });
    await leftBehind('gone:2', { name: 'a.pdf', bytes: bytes('other'), path: '/you/a.pdf' });
    const told: string[] = [];
    const off = onCopiesGone((keys) => void told.push(...keys));
    await forgetKept({ tab, name: 'a.pdf', path: '/me/a.pdf', saved: bytes('a') });
    off();
    expect(told).toEqual([gone]);
    expect(await keptNames()).toEqual(['gone:2']);
  });

  it('a window that is open keeps its own', async () => {
    await keepRecovery('open:1', { name: 'a.pdf', bytes: bytes('work under way'), path: '/me/a.pdf' });
    await forgetKept({ tab, name: 'a.pdf', path: '/me/a.pdf', saved: bytes('a') });
    expect(await keptNames()).toEqual(['open:1']);
  });

  it('by name alone: only one that is work on this very file', async () => {
    await leftBehind(gone, { name: 'a.pdf', bytes: bytes('old work'), saved: await digestOf(bytes('a')) });
    await leftBehind('gone:2', { name: 'a.pdf', bytes: bytes('other'), saved: await digestOf(bytes('b')) });
    await leftBehind('gone:3', { name: 'a.pdf', bytes: bytes('from before') });
    const file = { tab, name: 'a.pdf', saved: bytes('a') };
    expect(await keptOf(file)).toMatchObject({ copies: [gone], otherCopies: 2 });
    await forgetKept(file);
    expect((await keptNames()).sort()).toEqual(['gone:2', 'gone:3']);
  });

  it('work brought back goes on from its file: the versions before it are found', async () => {
    const was = { tab, name: 'a.pdf', saved: bytes('1') };
    await keepVersion(was, bytes('2'));
    await keepUnsaved(tab, savesOf(tab), { name: 'a.pdf', bytes: bytes('2 and more') }, bytes('2'));
    const [copy] = await pendingRecoveries();
    await adoptRecovery(copy!.tab, tab + 1, copy!);
    // Saved, and only then something is redacted, in a third tab.
    const saving = keepVersion({ tab: tab + 1, name: 'a.pdf', saved: bytes('2 and more') }, bytes('3'));
    await Promise.all([saving, noteSaved(tab + 1, bytes('3'))]);
    expect((await keptOf({ tab: tab + 2, name: 'a.pdf', saved: bytes('3') })).otherVersions).toBe(0);
  });

  it('one read before a save is not kept after it', async () => {
    const since = savesOf(tab);
    const saving = noteSaved(tab, bytes('without the word'));
    await keepUnsaved(tab, since, { name: 'a.pdf', bytes: bytes('with the word'), path: '/me/a.pdf' }, null);
    await saving;
    expect(await keptNames()).not.toContain(recoveryKey(tab));
  });
});
