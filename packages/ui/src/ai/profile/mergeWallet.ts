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
  // None of the profiles this was made on is there. Either nothing was kept yet, and
  // each window made its first profile itself, with an id of its own: theirs is the
  // same person. Or all was forgotten in another window and begun again. Only what is
  // new here is laid on theirs; whole, the forgotten name came back as a second
  // profile (L218), and so did a second one beside an empty first (L242).
  if (first && kept && !base.profiles.some((one) => theirs.profiles.some((other) => other.id === one.id))) {
    const empty = forgotten(base, mine, kept.name);
    const added = merge(base, empty, mine, 0) as Wallet;
    const asTheirs = (wallet: Wallet): Wallet => ({ ...wallet, profiles: wallet.profiles.map((one) => (one.id === first.id ? { ...one, id: kept.id } : one)) });
    return mergeWallets(asTheirs(empty), theirs, asTheirs(added));
  }
  // Read as anything stored is: two windows that each added to a full list have one too long,
  // and a forgotten profile has no name until it is given one here.
  return readWallet(merge(base, theirs, mine, 0), kept?.name ?? '');
}

/**
 * What `base` is once everything in it has been forgotten, for a change
 * (`mine`) made on it meanwhile: its first profile and those that were
 * changed are there, empty, so that only the change is laid on them. Their
 * names are forgotten too: the first is called `firstName`, and the others
 * are numbered after it when they are read.
 */
export function forgotten(base: Wallet, mine: Wallet, firstName: string): Wallet {
  const changed = (profile: WalletProfile) => mine.profiles.some((one) => one.id === profile.id && !same(one, profile));
  const profiles = base.profiles.filter((profile, index) => index === 0 || changed(profile)).map((profile, index) => ({ ...newProfile(index === 0 ? firstName : ''), id: profile.id }));
  return { ...emptyWallet(firstName), profiles };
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
  if ([base, theirs, mine].some((list) => list.some((item) => keyOf(item) === null))) return mergeNameless(base, theirs, mine, depth);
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

/**
 * Addresses, bank accounts and own details, which have nothing that tells
 * one from another: each is known by its place among those it was made from.
 * The later list was taken whole before, so an account typed in Settings was
 * gone when Ask ZOOD kept one too (L242). Theirs come first: they were there.
 */
function mergeNameless(base: unknown[], theirs: unknown[], mine: unknown[], depth: number): unknown[] {
  const [there, here] = [placed(base, theirs), placed(base, mine)];
  const out: unknown[] = [];
  base.forEach((from, index) => {
    const [a, b] = [there.at[index], here.at[index]];
    // Taken out by one and not touched by the other: out.
    if (a === undefined || b === undefined) {
      const left = a ?? b;
      if (left !== undefined && !same(left, from)) out.push(left);
    } else if (same(a, from) || same(b, from) || same(a, b) || (alike(a, from) && alike(b, from))) out.push(merge(from, a, b, depth + 1));
    // Another one altogether in its place, in one of them: both, and never the name of one on the number of the other.
    else out.push(a, b);
  });
  const isNew = here.added.filter((item) => !there.added.some((one) => same(one, item)));
  // An own detail is known by its label where it is filled in: the later value of it is the one.
  const again = (item: unknown) => isObject(item) && 'value' in item && isNew.some((one) => isObject(one) && one.label === item.label);
  return [...out, ...there.added.filter((item) => !again(item)), ...isNew];
}

/** Which item of `base` each item of `list` is: the same one, or the one that stood in its place. The others were added. */
function placed(base: unknown[], list: unknown[]): { at: unknown[]; added: unknown[] } {
  const at: unknown[] = base.map(() => undefined);
  const added: unknown[] = [];
  let next = 0;
  let changed: unknown[] = [];
  const upTo = (end: number) => {
    for (const item of changed) {
      if (next < end) at[next++] = item;
      else added.push(item);
    }
    changed = [];
    next = end;
  };
  for (const item of list) {
    const found = base.findIndex((one, index) => index >= next && same(one, item));
    if (found < 0) {
      changed.push(item);
      continue;
    }
    upTo(found);
    at[found] = item;
    next = found + 1;
  }
  upTo(base.length);
  return { at, added };
}

/** Whether `item` is `from` with something in it changed, and not another one: they have something in common. */
const alike = (item: unknown, from: unknown): boolean => isObject(item) && isObject(from) && Object.keys(from).some((key) => from[key] !== '' && same(from[key], item[key]));
