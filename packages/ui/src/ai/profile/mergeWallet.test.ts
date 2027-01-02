import { describe, expect, it } from 'vitest';
import { forgotten, mergeWallets } from './mergeWallet';
import { addFact, emptyAddress, emptyBank, newProfile, readWallet } from './wallet';
import type { Wallet } from './wallet';

const BASE = addFact(readWallet(null, 'Me'), 'Likes tea', 'typed');
const typed = (wallet: Wallet, key: 'nameEn' | 'phone' | 'email', value: string, index = 0): Wallet => ({
  ...wallet,
  profiles: wallet.profiles.map((one, i) => (i === index ? { ...one, details: { ...one.details, [key]: value } } : one)),
});

describe('two windows that change My details', () => {
  it('another box in each: both are kept', () => {
    const merged = mergeWallets(BASE, typed(BASE, 'phone', '0505550134'), typed(BASE, 'nameEn', 'Salem Test'));
    expect(merged.profiles[0]!.details).toMatchObject({ phone: '0505550134', nameEn: 'Salem Test' });
  });
  it('the first thing ever kept, in each of two windows: one profile with both', () => {
    // Each window made its own empty first profile (Ask ZOOD and Settings, L196).
    const [ask, settings] = [readWallet(null, 'Me'), readWallet(null, 'Me')];
    const merged = mergeWallets(ask, typed(settings, 'nameEn', 'Salem Test'), typed(ask, 'phone', '0505550134'));
    expect(merged.profiles).toHaveLength(1);
    expect(merged.profiles[0]).toMatchObject({ id: settings.profiles[0]!.id, details: { nameEn: 'Salem Test', phone: '0505550134' } });
  });
  it('the same box in each: the later one', () => {
    expect(mergeWallets(BASE, typed(BASE, 'phone', '1'), typed(BASE, 'phone', '2')).profiles[0]!.details.phone).toBe('2');
  });
  it('a fact told to Ask ZOOD and a name typed in Settings', () => {
    const merged = mergeWallets(BASE, addFact(BASE, 'My car is a Camry', 'chat'), typed(BASE, 'nameEn', 'Salem Test'));
    expect(merged.memory.map((one) => one.text).sort()).toEqual(['Likes tea', 'My car is a Camry']);
    expect(merged.profiles[0]!.details.nameEn).toBe('Salem Test');
  });
  it('a fact taken out in one stays out, whichever one it was', () => {
    const without = { ...BASE, memory: [] };
    expect(mergeWallets(BASE, typed(BASE, 'phone', '1'), without).memory).toEqual([]);
    expect(mergeWallets(BASE, without, typed(BASE, 'phone', '1')).memory).toEqual([]);
  });
  it('a profile taken out in one and changed in the other is kept, with the change', () => {
    const two = { ...BASE, profiles: [...BASE.profiles, newProfile('Company')] };
    const one = { ...two, profiles: two.profiles.slice(0, 1) };
    expect(mergeWallets(two, typed(two, 'phone', '7', 1), one).profiles).toHaveLength(2);
    expect(mergeWallets(two, one, typed(two, 'phone', '7', 1)).profiles[1]?.details.phone).toBe('7');
    expect(mergeWallets(two, one, typed(two, 'phone', '7')).profiles).toHaveLength(1);
  });
  it('everything forgotten in one: only what the other changed since is there', () => {
    const two = typed({ ...BASE, profiles: [...BASE.profiles, newProfile('Company')], labels: { mobile: 'phone' } }, 'nameEn', 'Salem', 1);
    const first = typed(two, 'phone', '7');
    expect(mergeWallets(two, forgotten(two, first, 'Me'), first)).toMatchObject({ profiles: [{ details: { phone: '7' } }], memory: [], labels: {} });
    const second = typed(two, 'phone', '8', 1);
    const merged = mergeWallets(two, forgotten(two, second, 'Me'), second);
    expect(merged.profiles).toHaveLength(2);
    expect(merged.profiles[1]!.details).toMatchObject({ phone: '8', nameEn: '' });
  });
  it('everything forgotten in one and a new name typed there: the other adds to that one, and nothing forgotten comes back', () => {
    const before = typed(typed({ ...BASE, labels: { mobile: 'phone' } }, 'nameEn', 'Salem Test'), 'phone', '0505550134');
    const bank = (iban: string) => ({ ...emptyBank(), iban });
    const old = { ...before, profiles: before.profiles.map((one) => ({ ...one, banks: [bank('OLD')] })) };
    const anew = typed(readWallet(null, 'Me'), 'nameEn', 'Other Name');
    const mine = typed({ ...old, profiles: old.profiles.map((one) => ({ ...one, banks: [...one.banks, bank('NEW')] })) }, 'email', 'salem@example.com');
    const merged = mergeWallets(old, anew, mine);
    expect(merged.profiles).toHaveLength(1);
    expect(merged.profiles[0]).toMatchObject({ id: anew.profiles[0]!.id, details: { nameEn: 'Other Name', phone: '', email: 'salem@example.com' } });
    expect(merged.profiles[0]!.banks.map((one) => one.iban)).toEqual(['NEW']);
    expect(merged.memory).toEqual([]);
    expect(merged.labels).toEqual({});
  });
  it('a label learnt in each', () => {
    const merged = mergeWallets(BASE, { ...BASE, labels: { mobile: 'phone' } }, { ...BASE, labels: { 'full name': 'nameEn' } });
    expect(merged.labels).toEqual({ mobile: 'phone', 'full name': 'nameEn' });
  });
  it('everything forgotten in one, where the first profile was empty: the second does not come back, and neither does its name (L242)', () => {
    const before = typed({ ...readWallet(null, 'Me'), profiles: [newProfile('Me'), newProfile('Sara')] }, 'nameEn', 'Sara Test', 1);
    const anew = typed(readWallet(null, 'Me'), 'nameEn', 'Other Name');
    const merged = mergeWallets(before, anew, typed(before, 'phone', '0505550134', 1));
    expect(merged.profiles.map((one) => [one.name, one.details.nameEn, one.details.phone])).toEqual([
      ['Me', 'Other Name', ''],
      ['Me 2', '', '0505550134'],
    ]);
    // Renamed here since, it has the name it was given.
    const renamed = { ...before, profiles: before.profiles.map((one, i) => (i === 1 ? { ...one, name: 'Company' } : one)) };
    expect(mergeWallets(before, anew, renamed).profiles.map((one) => one.name)).toEqual(['Me', 'Company']);
  });
  it('the empty first profile taken out in one and filled in the other: it is not the second one', () => {
    const two = { ...readWallet(null, 'Me'), profiles: [newProfile('Me'), { ...newProfile('Company'), details: { ...newProfile('').details, nameEn: 'ZOOD' } }] };
    const merged = mergeWallets(two, { ...two, profiles: two.profiles.slice(1) }, typed(two, 'phone', '7'));
    expect(merged.profiles.map((one) => [one.name, one.details.nameEn, one.details.phone])).toEqual([
      ['Me', '', '7'],
      ['Company', 'ZOOD', ''],
    ]);
  });
  it('an address in each: both, and the rest of both', () => {
    const at = (wallet: Wallet, text: string) => ({ ...wallet, profiles: wallet.profiles.map((one) => ({ ...one, addresses: [...one.addresses, { ...emptyAddress(), text }] })) });
    const merged = mergeWallets(BASE, typed(at(BASE, 'Riyadh'), 'phone', '1'), at(BASE, 'Jeddah'));
    expect(merged.profiles[0]!.addresses.map((one) => one.text)).toEqual(['Riyadh', 'Jeddah']);
    expect(merged.profiles[0]!.details.phone).toBe('1');
  });
  it('bank accounts, changed, taken out and added in two windows (L242)', () => {
    type Bank = Partial<ReturnType<typeof emptyBank>>;
    const held = (banks: Bank[]): Wallet => ({ ...BASE, profiles: BASE.profiles.map((one) => ({ ...one, banks: banks.map((bank) => ({ ...emptyBank(), ...bank })) })) });
    const merge = (base: Bank[], theirs: Bank[], mine: Bank[]) =>
      mergeWallets(held(base), held(theirs), held(mine)).profiles[0]!.banks.map((bank) => [bank.holder, bank.iban].filter(Boolean).join(' '));
    const [a, b, c] = [{ iban: '1' }, { iban: '2' }, { iban: '3' }];
    expect(merge([a], [a, b], [a, c])).toEqual(['1', '2', '3']);
    expect(merge([a], [a, b], [a, b])).toEqual(['1', '2']);
    expect(merge([a, b], [b], [a, b, c])).toEqual(['2', '3']);
    expect(merge([a, b], [a, b, c], [b])).toEqual(['2', '3']);
    // The first account is the one forms are filled from: changed, it stays the first.
    expect(merge([a, b], [a, b, c], [{ iban: '1b' }, b])).toEqual(['1b', '2', '3']);
    // One account, its holder changed in one and its number in the other.
    const salem = { bank: 'Al Rajhi', holder: 'Salem', iban: '1' };
    expect(merge([salem], [{ ...salem, holder: 'Salem Test' }], [{ ...salem, iban: '1b' }])).toEqual(['Salem Test 1b']);
    // Another account in its place: the changed holder is not put on that one's number.
    expect(merge([salem], [{ bank: 'SNB', holder: 'Sara', iban: '9' }], [{ ...salem, holder: 'Salem Test' }])).toEqual(['Sara 9', 'Salem Test 1']);
  });
  it('an own detail with the same label in each: the later value', () => {
    const own = (wallet: Wallet, value: string) => ({ ...wallet, profiles: wallet.profiles.map((one) => ({ ...one, custom: [...one.custom, { label: 'Car plate', value }] })) });
    expect(mergeWallets(BASE, own(BASE, '1'), own(BASE, '2')).profiles[0]!.custom).toEqual([{ label: 'Car plate', value: '2' }]);
  });
  it('the list is never longer than a stored one may be', () => {
    const more = (prefix: string): Wallet => ({ ...BASE, profiles: [...BASE.profiles, ...Array.from({ length: 9 }, (_, i) => newProfile(`${prefix}${i}`))] });
    expect(mergeWallets(BASE, more('a'), more('b')).profiles).toHaveLength(10);
  });
});
