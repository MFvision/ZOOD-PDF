import { emptyWallet, newProfile, readWallet } from './wallet';
import type { Wallet, WalletProfile } from './wallet';

/**
 * Two changes to the same details, kept both. Each window of ZOOD holds the
 * details itself, and the Ask ZOOD window is one of them: a change saved in
 * one was written over by the next save in another (2027-01-02). So a change
 * is measured from what it was made on (`base`) and laid on what is there
 * now (`theirs`). The same box changed in both: the later one (`mine`) stays.
 */
export function mergeWallets(base: Wallet, theirs: Wallet, mine: Wallet): Wallet {
  if (same(theirs, base) || same(theirs, mine)) return mine;
  if (same(mine, base)) return theirs;
  const first = base.profiles[0];
  const kept = theirs.profiles[0];
  // Before anything is kept, each window makes the first profile itself, with an
  // id of its own. Another window has kept its one since: it is the same person,
  // and not a second profile with the details of the first missing from it.
  if (first && kept && untouched(first) && !theirs.profiles.some((one) => one.id === first.id)) {
    const asKept = (wallet: Wallet): Wallet => ({ ...wallet, profiles: wallet.profiles.map((one) => (one.id === first.id ? { ...one, id: kept.id } : one)) });
    return mergeWallets(asKept(base), theirs, asKept(mine));
  }
  // None of the profiles this was made on is left, and others are there: all was
  // forgotten in another window and the person has begun again. Only what is new
  // here is laid on theirs; whole, the forgotten name came back as a second one (L218).
  if (first && kept && !base.profiles.some((one) => theirs.profiles.some((other) => other.id === one.id))) {
    const empty = forgotten(base, mine);
    const added = merge(base, empty, mine, 0) as Wallet;
    const asTheirs = (wallet: Wallet): Wallet => ({ ...wallet, profiles: wallet.profiles.map((one) => (one.id === first.id ? { ...one, id: kept.id } : one)) });
    return mergeWallets(asTheirs(empty), theirs, asTheirs(added));
  }
  // Read as anything stored is: two windows that each added to a full list have one too long.
  return readWallet(merge(base, theirs, mine, 0), mine.profiles[0]?.name ?? '');
}

/**
 * What `base` is once everything in it has been forgotten, for a change
 * (`mine`) made on it meanwhile: its first profile and those that were
 * changed are there, empty, so that only the change is laid on them.
 */
export function forgotten(base: Wallet, mine: Wallet): Wallet {
  const changed = (profile: WalletProfile) => mine.profiles.some((one) => one.id === profile.id && !same(one, profile));
  const profiles = base.profiles.filter((profile, index) => index === 0 || changed(profile)).map((profile) => ({ ...newProfile(profile.name), id: profile.id }));
  return { ...emptyWallet(base.profiles[0]?.name ?? ''), profiles };
}

/** As `newProfile` makes one: a name, and nothing in it. */
export const untouched = (profile: WalletProfile): boolean => same({ ...newProfile(profile.name), id: '' }, { ...profile, id: '' });

/** Details are four levels deep; more than this is none of ours, and is taken whole. */
const MAX_DEPTH = 8;

export const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** What tells one item of a list from another: its id, or itself when it is a word. Null for a list whose items have neither. */
const keyOf = (item: unknown): string | null => (typeof item === 'string' ? item : isObject(item) && typeof item.id === 'string' ? item.id : null);

function merge(base: unknown, theirs: unknown, mine: unknown, depth: number): unknown {
  if (same(mine, base)) return theirs;
  if (same(theirs, base) || same(theirs, mine) || depth >= MAX_DEPTH) return mine;
  if (isObject(theirs) && isObject(mine)) {
    const from = isObject(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = merge(from[key], theirs[key], mine[key], depth + 1);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  if (Array.isArray(theirs) && Array.isArray(mine)) return mergeLists(Array.isArray(base) ? base : [], theirs, mine, depth);
  return mine;
}

/** Each item by its key: taken out by one and not touched by the other, it is out; added by either, it is in. */
function mergeLists(base: unknown[], theirs: unknown[], mine: unknown[], depth: number): unknown {
  // Addresses, bank accounts and own details have no name of their own: the later
  // list, whole; or only what is new in it, where the others were all taken out.
  if ([base, theirs, mine].some((list) => list.some((item) => keyOf(item) === null))) return theirs.length > 0 ? mine : mine.filter((item) => !base.some((one) => same(one, item)));
  const byKey = (list: unknown[]) => new Map(list.map((item) => [keyOf(item), item] as const));
  const [from, there, here] = [byKey(base), byKey(theirs), byKey(mine)];
  const out: unknown[] = [];
  for (const [key, item] of here) {
    const value = merge(from.get(key), there.get(key), item, depth + 1);
    if (value !== undefined) out.push(value);
  }
  for (const [key, item] of there) {
    if (here.has(key)) continue;
    // Not here: added there, or taken out here and changed there since.
    if (!same(item, from.get(key))) out.push(item);
  }
  return out;
}
