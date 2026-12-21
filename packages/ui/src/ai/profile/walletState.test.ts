import { beforeEach, describe, expect, it, vi } from 'vitest';

// A store whose read can be made to fail, as a locked keychain or a damaged entry does.
const store = {
  stored: null as unknown,
  failRead: false,
  saves: 0,
  where: () => 'memory' as const,
  load: vi.fn(async () => {
    if (store.failRead) throw new Error('locked');
    return store.stored;
  }),
  save: vi.fn(async (wallet: unknown) => {
    store.saves += 1;
    store.stored = JSON.parse(JSON.stringify(wallet));
  }),
  clear: vi.fn(async () => {
    store.stored = null;
  }),
};
vi.mock('./store', () => ({ profileStore: () => store }));

async function fresh() {
  vi.resetModules();
  return import('./walletState');
}

beforeEach(() => {
  store.stored = null;
  store.failRead = false;
  store.saves = 0;
});

describe('My details that cannot be read are never saved over (sweep D2)', () => {
  it('refuses to save while the saved details cannot be read', async () => {
    const { loadWallet, saveWallet, walletUnreadable, WALLET_UNREADABLE } = await fresh();
    const { readWallet } = await import('./wallet');
    const kept = readWallet(null, 'Me');
    kept.profiles[0]!.details.nameEn = 'Mohammed';
    store.stored = JSON.parse(JSON.stringify(kept));
    store.failRead = true;

    const shown = await loadWallet('Me');
    expect(shown.profiles[0]!.details.nameEn).toBe('');
    expect(walletUnreadable()).toBe(true);

    await expect(saveWallet(shown)).rejects.toThrow(WALLET_UNREADABLE);
    expect(store.saves).toBe(0);
    expect((store.stored as typeof kept).profiles[0]!.details.nameEn).toBe('Mohammed');
  });

  it('once readable again, shows what is stored and still does not write the empty card over it', async () => {
    const { loadWallet, saveWallet, walletUnreadable } = await fresh();
    const { readWallet } = await import('./wallet');
    const kept = readWallet(null, 'Me');
    kept.profiles[0]!.details.nameEn = 'Mohammed';
    store.stored = JSON.parse(JSON.stringify(kept));
    store.failRead = true;
    const shown = await loadWallet('Me');

    store.failRead = false;
    await expect(saveWallet(shown)).rejects.toThrow();
    expect(store.saves).toBe(0);
    expect(walletUnreadable()).toBe(false);
    expect((await loadWallet('Me')).profiles[0]!.details.nameEn).toBe('Mohammed');
  });

  it('saves as before when the details were read', async () => {
    const { loadWallet, saveWallet } = await fresh();
    const wallet = await loadWallet('Me');
    wallet.profiles[0]!.details.nameEn = 'Mohammed';
    await saveWallet(wallet);
    expect(store.saves).toBe(1);
  });
});
