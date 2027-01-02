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
 * one from another: each is known by what it was made from (`placed`).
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
    } else if (together(from, a, b)) out.push(merge(from, a, b, depth + 1));
    // It may be another one in one of them: both, and never the bank of one with the number of the other.
    else out.push(a, b);
  });
  const isNew = here.added.filter((item) => !there.added.some((one) => same(one, item)));
  // An own detail is known by its label where it is filled in: the later value of it is the one.
  const again = (item: unknown) => isObject(item) && 'value' in item && isNew.some((one) => isObject(one) && one.label === item.label);
  return [...out, ...there.added.filter((item) => !again(item)), ...isNew];
}

/**
 * Which item of `base` each item of `list` is, in their order: the same one,
 * or it with a change, or what now stands in its place (the first account is
 * the one forms are filled from). The others were added.
 */
function placed(base: unknown[], list: unknown[]): { at: unknown[]; added: unknown[] } {
  const at: unknown[] = base.map(() => undefined);
  const added: unknown[] = [];
  /** `items` laid on the places from `next` to `end`: those that are it by the first rule, and between them by the rest. */
  const lay = (items: unknown[], next: number, end: number, [is, ...rest]: ((item: unknown, from: unknown) => boolean)[]) => {
    if (is === undefined) return void added.push(...items);
    let between: unknown[] = [];
    for (const item of items) {
      const found = base.findIndex((one, index) => index >= next && index < end && is(item, one));
      if (found < 0) {
        between.push(item);
        continue;
      }
      lay(between, next, found, rest);
      between = [];
      at[found] = item;
      next = found + 1;
    }
    lay(between, next, end, rest);
  };
  lay(list, 0, base.length, [same, alike, () => true]);
  return { at, added };
}

/** The boxes of `from` that say something else in `item`, and those that were empty. */
function boxes(item: Record<string, unknown>, from: Record<string, unknown>): { other: string[]; filled: string[] } {
  const changed = Object.keys(from).filter((key) => !same(from[key], item[key]));
  return { other: changed.filter((key) => from[key] !== ''), filled: changed.filter((key) => from[key] === '') };
}

const sameNumber = (one: Record<string, unknown>, other: Record<string, unknown>): boolean => one.iban !== undefined && one.iban !== '' && one.iban === other.iban;

/**
 * Whether `item` is `from` with a change, and not another one: an account
 * with the same number, or anything with no more than one box of it changed.
 * One box in common is not enough: all of a person's accounts have the same
 * holder, and most of their addresses the same city. Taken for a change, a
 * new account at Al Rajhi got the number of the old one at SNB (L242).
 */
function alike(item: unknown, from: unknown): boolean {
  if (!isObject(item) || !isObject(from)) return false;
  if (sameNumber(item, from)) return true;
  const { other } = boxes(item, from);
  const said = Object.values(from).filter((value) => value !== '').length;
  return other.length === 0 || (other.length === 1 && said > 1);
}

/**
 * Whether two changes to one item are laid on each other. Where both say
 * something else in the same box, and one of them in others too, each may
 * have made another account out of one that had little in it.
 */
function together(from: unknown, a: unknown, b: unknown): boolean {
  if (same(a, from) || same(b, from) || same(a, b)) return true;
  if (!isObject(from) || !isObject(a) || !isObject(b) || !alike(a, from) || !alike(b, from)) return false;
  if (sameNumber(a, b)) return true;
  const changed = [a, b].map((item) => boxes(item, from)).map(({ other, filled }) => [...other, ...filled]);
  const clash = changed[0]!.some((key) => changed[1]!.includes(key) && !same(a[key], b[key]));
  return !clash || changed.every((keys) => keys.length === 1);
}
