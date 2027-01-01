import { describe, expect, it } from 'vitest';
import { fileKey, forgetVersions, keepRecovery, keepVersion, listVersions, pendingRecoveries } from './versions';

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

describe('versions of a file something was redacted in', () => {
  it('all go, and another file keeps its own', async () => {
    const [mine, other] = [fileKey('a.pdf', '/me/a.pdf'), fileKey('a.pdf', '/me/a.pdf copy.pdf')];
    await keepVersion(mine, 'a.pdf', bytes('with the word'));
    await keepVersion(other, 'a.pdf copy.pdf', bytes('another file'));
    await forgetVersions(mine);
    expect(await listVersions(mine)).toEqual([]);
    expect(await listVersions(other)).toHaveLength(1);
  });

  it('one still being kept when they are deleted is deleted too', async () => {
    const key = fileKey('b.pdf');
    const keeping = keepVersion(key, 'b.pdf', bytes('with the word'));
    await forgetVersions(key);
    await keeping;
    expect(await listVersions(key)).toEqual([]);
  });

  it('a copy for after a crash says that something was taken out', async () => {
    await keepRecovery('run:1', { name: 'c.pdf', bytes: bytes('c'), takenOut: true });
    await keepRecovery('run:2', { name: 'd.pdf', bytes: bytes('d') });
    const found = await pendingRecoveries();
    expect(found.map((one) => [one.name, one.takenOut]).sort()).toEqual([['c.pdf', true], ['d.pdf', undefined]]);
  });
});
