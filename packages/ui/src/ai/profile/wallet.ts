import { joinTwoPartLetters } from '../../i18n/arabicLetters';
import { own } from '../../core/own';
import { dateFrom, fitted } from './fit';
import type { Box } from './fit';
import type { Lang, TKey } from '../../i18n/messages';

/**
 * The Wallet: the person's saved details for filling forms, as Chrome keeps
 * addresses and cards — several profiles (Me, Work, a family member, the
 * company), each with its identity, contact and work details, its
 * addresses and bank accounts, and any detail of its own — and the Memory:
 * short facts about the person the on-device AI may use, each one saved by
 * their own tap. Also the form labels it has learnt to read as a detail.
 *
 * Every field is optional. It is all kept encrypted (`store.ts`) and read
 * back as data, every field checked and cut to size: a damaged or hostile
 * stored copy can never break the interface or grow without end.
 */

export const DETAIL_KEYS = [
  'nameAr',
  'nameEn',
  'nationalId',
  'passportNo',
  'passportExpiry',
  'nationality',
  'birthDate',
  'phone',
  'phone2',
  'email',
  'employer',
  'jobTitle',
  'employeeNo',
  'crNumber',
  'vatNumber',
] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];

export const ADDRESS_KEYS = ['building', 'street', 'district', 'city', 'postcode', 'additional', 'text'] as const;
export type AddressKey = (typeof ADDRESS_KEYS)[number];
export type Address = Record<AddressKey | 'label', string>;

export const BANK_KEYS = ['bank', 'holder', 'iban'] as const;
export type BankKey = (typeof BANK_KEYS)[number];
export type BankAccount = Record<BankKey | 'label', string>;

export interface CustomDetail {
  label: string;
  value: string;
}

export interface WalletProfile {
  id: string;
  name: string;
  details: Record<DetailKey, string>;
  addresses: Address[];
  banks: BankAccount[];
  custom: CustomDetail[];
}

export interface MemoryFact {
  id: string;
  text: string;
  /** Where it came from: typed in Settings, said in the chat, or saved from a form. */
  source: 'typed' | 'chat' | 'form';
  /** When it was saved, in milliseconds. */
  at: number;
}

export interface Wallet {
  v: 2;
  profiles: WalletProfile[];
  memory: MemoryFact[];
  /** The AI may read the Memory at all. */
  memoryOn: boolean;
  /** …and a model on another company's servers may read it too (off unless turned on). */
  memoryToCloud: boolean;
  /** Form labels, as `labelKey` writes them, read as a detail (a `Target`). */
  labels: Record<string, Target>;
  /** Form labels (as `labelKey` writes them) the person said never to offer to remember. */
  never: string[];
  /**
   * What the person typed before and chose to keep, newest first, by the
   * detail it was (a `Target`) or, for a label that is no detail, by that
   * label as `labelKey` writes it: offered again when such a field is filled.
   */
  history: Record<string, string[]>;
  /** Whether ZOOD may ask to remember what is typed into forms or said in the chat. Off: it never asks. */
  learnOn: boolean;
}

/** What one form field can be filled with: a detail, a part of the first address or bank account, or a custom detail by its label. */
export type Target = DetailKey | `address.${AddressKey}` | `bank.${BankKey}` | `custom.${string}`;

export const LIMITS = { profiles: 10, addresses: 5, banks: 5, custom: 30, memory: 100, labels: 300, value: 200, fact: 300, name: 40, never: 100, history: 60, historyValues: 3, historyValue: 80 } as const;

/** The details shown in the Wallet, section by section, each with its label and how it is typed. */
export interface DetailField {
  key: DetailKey;
  label: TKey;
  dir: 'ltr' | 'rtl' | 'auto';
  type: 'text' | 'tel' | 'email' | 'date';
  /** Shown as dots until revealed: an ID or passport number. */
  secret?: boolean;
}

export const DETAIL_SECTIONS: readonly { title: TKey; fields: readonly DetailField[] }[] = [
  {
    title: 'wallet.identity',
    fields: [
      { key: 'nameAr', label: 'profile.nameAr', dir: 'rtl', type: 'text' },
      { key: 'nameEn', label: 'profile.nameEn', dir: 'ltr', type: 'text' },
      { key: 'nationalId', label: 'profile.nationalId', dir: 'ltr', type: 'text', secret: true },
      { key: 'passportNo', label: 'wallet.passportNo', dir: 'ltr', type: 'text', secret: true },
      { key: 'passportExpiry', label: 'wallet.passportExpiry', dir: 'ltr', type: 'date' },
      { key: 'nationality', label: 'wallet.nationality', dir: 'auto', type: 'text' },
      { key: 'birthDate', label: 'profile.birthDate', dir: 'ltr', type: 'date' },
    ],
  },
  {
    title: 'wallet.contact',
    fields: [
      { key: 'phone', label: 'profile.phone', dir: 'ltr', type: 'tel' },
      { key: 'phone2', label: 'wallet.phone2', dir: 'ltr', type: 'tel' },
      { key: 'email', label: 'profile.email', dir: 'ltr', type: 'email' },
    ],
  },
  {
    title: 'wallet.work',
    fields: [
      { key: 'employer', label: 'profile.employer', dir: 'auto', type: 'text' },
      { key: 'jobTitle', label: 'wallet.jobTitle', dir: 'auto', type: 'text' },
      { key: 'employeeNo', label: 'wallet.employeeNo', dir: 'ltr', type: 'text' },
      { key: 'crNumber', label: 'wallet.crNumber', dir: 'ltr', type: 'text' },
      { key: 'vatNumber', label: 'wallet.vatNumber', dir: 'ltr', type: 'text' },
    ],
  },
];

export const ADDRESS_FIELDS: readonly { key: AddressKey; label: TKey; dir: 'ltr' | 'auto' }[] = [
  { key: 'building', label: 'wallet.building', dir: 'ltr' },
  { key: 'street', label: 'wallet.street', dir: 'auto' },
  { key: 'district', label: 'wallet.district', dir: 'auto' },
  { key: 'city', label: 'wallet.city', dir: 'auto' },
  { key: 'postcode', label: 'wallet.postcode', dir: 'ltr' },
  { key: 'additional', label: 'wallet.additional', dir: 'ltr' },
  { key: 'text', label: 'wallet.addressText', dir: 'auto' },
];

export const BANK_FIELDS: readonly { key: BankKey; label: TKey; dir: 'ltr' | 'auto'; secret?: boolean }[] = [
  { key: 'bank', label: 'wallet.bank', dir: 'auto' },
  { key: 'holder', label: 'wallet.holder', dir: 'auto' },
  { key: 'iban', label: 'profile.iban', dir: 'ltr', secret: true },
];

const emptyDetails = (): Record<DetailKey, string> => Object.fromEntries(DETAIL_KEYS.map((key) => [key, ''])) as Record<DetailKey, string>;
export const emptyAddress = (): Address => ({ label: '', building: '', street: '', district: '', city: '', postcode: '', additional: '', text: '' });
export const emptyBank = (): BankAccount => ({ label: '', bank: '', holder: '', iban: '' });

let counter = 0;
export function newId(): string {
  counter += 1;
  return `${Date.now().toString(36)}${counter.toString(36)}`;
}

export function newProfile(name: string): WalletProfile {
  return { id: newId(), name: name.slice(0, LIMITS.name), details: emptyDetails(), addresses: [], banks: [], custom: [] };
}

export function emptyWallet(firstName: string): Wallet {
  return { v: 2, profiles: [newProfile(firstName)], memory: [], memoryOn: true, memoryToCloud: false, labels: {}, never: [], history: {}, learnOn: true };
}

/* --------------------------------------------------------------- reading */

const obj = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
const arr = (value: unknown, max: number): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);

function readProfile(raw: unknown, fallbackName: string): WalletProfile {
  const p = obj(raw);
  const details = obj(p.details);
  return {
    id: str(p.id, 40) || newId(),
    name: str(p.name, LIMITS.name) || fallbackName,
    details: Object.fromEntries(DETAIL_KEYS.map((key) => [key, str(details[key], LIMITS.value)])) as Record<DetailKey, string>,
    addresses: arr(p.addresses, LIMITS.addresses).map((one) => {
      const a = obj(one);
      return { label: str(a.label, LIMITS.name), ...Object.fromEntries(ADDRESS_KEYS.map((key) => [key, str(a[key], LIMITS.value)])) } as Address;
    }),
    banks: arr(p.banks, LIMITS.banks).map((one) => {
      const b = obj(one);
      return { label: str(b.label, LIMITS.name), ...Object.fromEntries(BANK_KEYS.map((key) => [key, str(b[key], LIMITS.value)])) } as BankAccount;
    }),
    custom: arr(p.custom, LIMITS.custom)
      .map((one) => ({ label: str(obj(one).label, LIMITS.name), value: str(obj(one).value, LIMITS.value) }))
      .filter((one) => one.label.trim() !== ''),
  };
}

export function isTarget(value: string): value is Target {
  if ((DETAIL_KEYS as readonly string[]).includes(value)) return true;
  const [kind, part] = value.split('.', 2) as [string, string | undefined];
  if (kind === 'address') return (ADDRESS_KEYS as readonly string[]).includes(part ?? '');
  if (kind === 'bank') return (BANK_KEYS as readonly string[]).includes(part ?? '');
  return kind === 'custom' && (part ?? '').length > 0 && value.length <= 60;
}

/**
 * A stored Wallet, every part checked; anything else in it is dropped. The
 * single card of nine details kept before the Wallet existed becomes its
 * first profile, `firstName` (the interface's word for "Me").
 */
export function readWallet(raw: unknown, firstName: string): Wallet {
  const w = obj(raw);
  if (w.v !== 2) {
    // The earlier card: nine details at the top level.
    const wallet = emptyWallet(firstName);
    const first = wallet.profiles[0]!;
    for (const key of ['nameAr', 'nameEn', 'nationalId', 'phone', 'email', 'employer', 'birthDate'] as const) first.details[key] = str(w[key], LIMITS.value);
    const address = str(w.address, LIMITS.value);
    if (address.trim()) first.addresses.push({ ...emptyAddress(), text: address });
    const iban = str(w.iban, LIMITS.value);
    if (iban.trim()) first.banks.push({ ...emptyBank(), iban });
    return wallet;
  }
  const profiles = arr(w.profiles, LIMITS.profiles).map((one, index) => readProfile(one, index === 0 ? firstName : `${firstName} ${index + 1}`));
  const labels: Record<string, Target> = {};
  for (const [label, target] of Object.entries(obj(w.labels)).slice(0, LIMITS.labels)) {
    if (label.length <= 120 && typeof target === 'string' && isTarget(target)) labels[label] = target;
  }
  const history: Record<string, string[]> = {};
  for (const [key, values] of Object.entries(obj(w.history)).slice(0, LIMITS.history)) {
    const kept = arr(values, LIMITS.historyValues)
      .map((value) => str(value, LIMITS.historyValue).trim())
      .filter((value) => value !== '');
    if (key.length > 0 && key.length <= 120 && kept.length > 0) history[key] = kept;
  }
  return {
    v: 2,
    profiles: profiles.length > 0 ? profiles : [newProfile(firstName)],
    memory: arr(w.memory, LIMITS.memory)
      .map((one) => {
        const f = obj(one);
        const source = f.source === 'chat' || f.source === 'form' ? f.source : 'typed';
        return { id: str(f.id, 40) || newId(), text: str(f.text, LIMITS.fact).trim(), source, at: typeof f.at === 'number' && Number.isFinite(f.at) ? f.at : 0 } satisfies MemoryFact;
      })
      .filter((fact) => fact.text !== ''),
    memoryOn: typeof w.memoryOn === 'boolean' ? w.memoryOn : true,
    memoryToCloud: w.memoryToCloud === true,
    labels,
    never: arr(w.never, LIMITS.never)
      .map((one) => str(one, 120))
      .filter((one) => one !== ''),
    history,
    learnOn: typeof w.learnOn === 'boolean' ? w.learnOn : true,
  };
}

export function profileHasDetails(profile: WalletProfile): boolean {
  return (
    DETAIL_KEYS.some((key) => profile.details[key].trim() !== '') ||
    profile.addresses.some((a) => ADDRESS_KEYS.some((key) => a[key].trim() !== '')) ||
    profile.banks.some((b) => BANK_KEYS.some((key) => b[key].trim() !== '')) ||
    profile.custom.some((c) => c.value.trim() !== '')
  );
}

/** The value a profile holds for `target`, or '' (the first address and bank account answer for theirs). */
export function valueOf(profile: WalletProfile, target: Target): string {
  if ((DETAIL_KEYS as readonly string[]).includes(target)) return profile.details[target as DetailKey].trim();
  const [kind, part] = target.split('.', 2) as [string, string];
  if (kind === 'address') {
    const address = profile.addresses[0];
    if (!address) return '';
    if (part === 'text') return (address.text || [address.building, address.street, address.district, address.city, address.postcode].filter((x) => x.trim()).join('، ')).trim();
    return address[part as AddressKey].trim();
  }
  if (kind === 'bank') return profile.banks[0]?.[part as BankKey].trim() ?? '';
  const label = target.slice('custom.'.length);
  return profile.custom.find((c) => c.label === label)?.value.trim() ?? '';
}

/* --------------------------------------------------------- for the model */

/** Each detail's label in both languages, so a model matches Arabic and English labels alike. */
export const TARGET_WORDS: Record<DetailKey | `address.${AddressKey}` | `bank.${BankKey}`, { ar: string; en: string }> = {
  nameAr: { ar: 'الاسم (بالعربية)', en: 'Name (Arabic)' },
  nameEn: { ar: 'الاسم (بالإنجليزية)', en: 'Name (English)' },
  nationalId: { ar: 'رقم الهوية الوطنية / الإقامة', en: 'National ID / Iqama number' },
  passportNo: { ar: 'رقم جواز السفر', en: 'Passport number' },
  passportExpiry: { ar: 'تاريخ انتهاء الجواز', en: 'Passport expiry date' },
  nationality: { ar: 'الجنسية', en: 'Nationality' },
  birthDate: { ar: 'تاريخ الميلاد', en: 'Date of birth' },
  phone: { ar: 'رقم الجوال', en: 'Mobile phone' },
  phone2: { ar: 'هاتف آخر', en: 'Other phone' },
  email: { ar: 'البريد الإلكتروني', en: 'E-mail' },
  employer: { ar: 'جهة العمل', en: 'Employer' },
  jobTitle: { ar: 'المسمى الوظيفي', en: 'Job title' },
  employeeNo: { ar: 'الرقم الوظيفي', en: 'Employee number' },
  crNumber: { ar: 'رقم السجل التجاري', en: 'Commercial registration (CR) number' },
  vatNumber: { ar: 'الرقم الضريبي', en: 'VAT number' },
  'address.building': { ar: 'رقم المبنى', en: 'Building number' },
  'address.street': { ar: 'الشارع', en: 'Street' },
  'address.district': { ar: 'الحي', en: 'District' },
  'address.city': { ar: 'المدينة', en: 'City' },
  'address.postcode': { ar: 'الرمز البريدي', en: 'Postal code' },
  'address.additional': { ar: 'الرقم الإضافي', en: 'Additional number' },
  'address.text': { ar: 'العنوان', en: 'Address' },
  'bank.bank': { ar: 'البنك', en: 'Bank' },
  'bank.holder': { ar: 'اسم صاحب الحساب', en: 'Account holder' },
  'bank.iban': { ar: 'الآيبان', en: 'IBAN' },
};

export const ALL_TARGETS = Object.keys(TARGET_WORDS) as (keyof typeof TARGET_WORDS)[];

export function targetWords(target: Target, lang: Lang): string {
  if (target.startsWith('custom.')) return target.slice('custom.'.length);
  const words = TARGET_WORDS[target as keyof typeof TARGET_WORDS];
  return words ? words[lang] : target;
}

/**
 * A profile as smart fill sends it: one line per filled detail, labelled in
 * both languages, the interface's language first. Empty details are not
 * mentioned at all, so the model has nothing to invent from.
 */
export function walletDetails(profile: WalletProfile, lang: Lang): string {
  const lines: string[] = [];
  const label = (words: { ar: string; en: string }) => (lang === 'ar' ? `${words.ar} / ${words.en}` : `${words.en} / ${words.ar}`);
  for (const target of ALL_TARGETS) {
    if (target === 'address.text' && profile.addresses[0] && !profile.addresses[0].text.trim()) continue;
    const value = valueOf(profile, target);
    if (value) lines.push(`${label(TARGET_WORDS[target])}: ${value}`);
  }
  profile.addresses.slice(1).forEach((address, index) => {
    const value = valueOf({ ...profile, addresses: [address] }, 'address.text');
    if (value) lines.push(`${label(TARGET_WORDS['address.text'])} ${index + 2}${address.label ? ` (${address.label})` : ''}: ${value}`);
  });
  profile.banks.slice(1).forEach((bank, index) => {
    if (bank.iban.trim()) lines.push(`${label(TARGET_WORDS['bank.iban'])} ${index + 2}${bank.bank ? ` (${bank.bank})` : ''}: ${bank.iban.trim()}`);
  });
  for (const custom of profile.custom) if (custom.value.trim()) lines.push(`${custom.label}: ${custom.value.trim()}`);
  return lines.join('\n');
}

/** The Memory as a model reads it, or '' when there is none to give. */
export function memoryText(wallet: Wallet): string {
  if (!wallet.memoryOn || wallet.memory.length === 0) return '';
  return wallet.memory.map((fact) => `- ${fact.text}`).join('\n');
}

/* ------------------------------------------------------------ the labels */

/** A label as it is compared: no tashkeel or tatweel, one form of alef, yaa and taa marbuta, lower case, words only. */
export function labelKey(label: string): string {
  return joinTwoPartLetters(label.normalize('NFKC'))
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * A label as its words are read: `labelKey`, with ٢ as 2. Kept apart from it
 * because what the person taught is stored under `labelKey`'s own form.
 */
const readKey = (label: string): string => labelKey(label).replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));

/** Words that mean a detail, in Arabic and English, written as `labelKey` writes them. The longest match wins. */
const WORDS: readonly [Target, readonly string[]][] = [
  ['nameEn', ['english name', 'name in english', 'الاسم بالانجليزي', 'الاسم بالانجليزيه', 'الاسم باللغه الانجليزيه', 'full name english']],
  ['nameAr', ['arabic name', 'name in arabic', 'الاسم بالعربي', 'الاسم بالعربيه', 'الاسم باللغه العربيه']],
  ['nationalId', ['رقم الهويه', 'الهويه الوطنيه', 'رقم الاقامه', 'رقم الهويه الاقامه', 'رقم الهويه الوطنيه', 'رقم السجل المدني', 'السجل المدني', 'رقم الهويه او الاقامه', 'هويه', 'الهويه', 'اقامه', 'iqama', 'iqama no', 'iqama number', 'national id', 'national id number', 'national id no', 'id number', 'id no', 'id iqama', 'saudi id', 'saudi id number', 'resident id', 'resident id number', 'بطاقه الاحوال', 'رقم بطاقه الاحوال', 'civil id', 'nationalid', 'idnumber']],
  ['passportExpiry', ['passport expiry', 'passport expiration', 'expiry of passport', 'passport expiry date', 'passport valid until', 'تاريخ انتهاء الجواز', 'انتهاء الجواز', 'تاريخ انتهاء جواز السفر', 'انتهاء جواز السفر', 'صلاحيه الجواز', 'صلاحيه جواز السفر']],
  ['passportNo', ['passport', 'passport no', 'passport number', 'جواز', 'الجواز', 'رقم الجواز', 'جواز السفر', 'رقم جواز السفر']],
  ['nationality', ['nationality', 'الجنسيه', 'جنسيه', 'جنسيتك']],
  ['birthDate', ['date of birth', 'birth date', 'birthdate', 'birthday', 'dob', 'd o b', 'تاريخ الولاده', 'تاريخ الميلاد', 'تاريخ ميلاد', 'تاريخ ميلادك', 'الميلاد']],
  ['phone2', ['other phone', 'other mobile', 'alternative phone', 'alternative mobile', 'alternative number', 'alternate phone', 'alternate mobile', 'alternate number', 'secondary phone', 'secondary mobile', 'second phone', 'second mobile', 'mobile 2', 'mobile number 2', 'mobile no 2', 'phone 2', 'phone number 2', 'phone no 2', 'work phone', 'work phone number', 'work telephone', 'work mobile', 'phone work', 'office phone', 'office phone number', 'office telephone', 'phone office', 'business phone', 'هاتف العمل', 'رقم هاتف العمل', 'جوال العمل', 'هاتف المكتب', 'رقم هاتف المكتب', 'هاتف اخر', 'رقم هاتف اخر', 'جوال اخر', 'رقم جوال اخر', 'جوال بديل', 'رقم جوال بديل', 'هاتف بديل', 'رقم بديل', 'الجوال الثاني', 'رقم الجوال الثاني', 'رقم الجوال 2', 'الجوال 2', 'جوال 2']],
  ['phone', ['mobile', 'mobile number', 'mobile no', 'cell', 'cell phone', 'contact number', 'contact no', 'phone', 'phone number', 'phone no', 'telephone', 'tel', 'جوال', 'الجوال', 'رقم الجوال', 'جوالك', 'رقم جوالك', 'رقم جوال', 'هاتف', 'رقم الهاتف', 'الهاتف', 'رقم التواصل', 'رقم الاتصال', 'الهاتف المحمول', 'رقم الهاتف المحمول', 'موبايل', 'الموبايل', 'رقم الموبايل', 'تلفون', 'التلفون', 'رقم التلفون', 'تليفون', 'التليفون', 'رقم التليفون', 'mob', 'mob no', 'whatsapp', 'whatsapp number', 'whatsapp no', 'واتساب', 'الواتساب', 'رقم الواتساب', 'واتس اب', 'رقم الواتس اب']],
  ['email', ['email', 'e mail', 'email address', 'e mail address', 'mail address', 'work email', 'work e mail', 'business email', 'business e mail', 'بريد', 'بريدك', 'بريدك الالكتروني', 'بريد العمل', 'البريد الالكتروني للعمل', 'البريد', 'البريد الالكتروني', 'بريد الكتروني', 'الايميل', 'ايميل']],
  ['jobTitle', ['job title', 'jobtitle', 'position', 'occupation', 'designation', 'profession', 'المسمي الوظيفي', 'الوظيفه', 'المهنه', 'مسمي الوظيفه']],
  ['employeeNo', ['employee no', 'employee number', 'employee id', 'staff id', 'staff no', 'staff number', 'badge number', 'الرقم الوظيفي', 'رقم الموظف']],
  ['employer', ['employer', 'company', 'company name', 'organization', 'organisation', 'place of work', 'جهه العمل', 'اسم الشركه', 'الشركه', 'المنشاه', 'اسم المنشاه', 'مكان العمل', 'اسم جهه العمل']],
  ['crNumber', ['commercial registration', 'commercial registration number', 'commercial registration no', 'cr no', 'cr number', 'cr', 'السجل التجاري', 'رقم السجل التجاري', 'رقم السجل']],
  ['vatNumber', ['vat', 'vat number', 'vat no', 'tax number', 'tax id', 'trn', 'الرقم الضريبي', 'رقم ضريبه القيمه المضافه', 'الرقم الضريبي للمنشاه']],
  ['address.building', ['building', 'building no', 'building number', 'رقم المبني', 'المبني']],
  ['address.street', ['street', 'street name', 'الشارع', 'اسم الشارع']],
  ['address.district', ['district', 'neighborhood', 'neighbourhood', 'الحي', 'اسم الحي']],
  ['address.city', ['city', 'town', 'المدينه', 'مدينه']],
  ['address.postcode', ['postal code', 'postcode', 'post code', 'zip', 'zip code', 'الرمز البريدي']],
  ['address.additional', ['additional number', 'additional no', 'الرقم الاضافي']],
  ['address.text', ['address', 'مقر السكن', 'محل السكن', 'مكان السكن', 'العنوان', 'عنوان', 'عنوانك', 'العنوان الوطني', 'national address']],
  ['bank.iban', ['iban', 'iban number', 'iban no', 'ايبان', 'الايبان', 'رقم الايبان', 'رقم الايبان الدولي', 'رقم الحساب البنكي', 'رقم الحساب', 'رقم الحساب الدولي', 'account number', 'account no']],
  ['bank.holder', ['account holder', 'account name', 'beneficiary', 'اسم صاحب الحساب', 'اسم صاحب الحساب البنكي', 'اسم المستفيد']],
  ['bank.bank', ['bank', 'bank name', 'البنك', 'اسم البنك']],
];

const hasArabic = (text: string) => /[؀-ۿ]/.test(text);

/** Words split where they stand, for the lists below. */
const list = (words: string): string[] => words.trim().split(/\s+/);

/**
 * People and bodies other than the person filling the form in, as `bare`
 * writes them: a detail asked for beside one of these is theirs. "Emergency
 * contact number" was filled with the person's own number, and "Manager
 * name" with their own name, because one known word in a label was enough
 * (2026-12-31).
 *
 * «الجد» is not here: a scan's «الجوال» is read so, and `readLabel` leaves
 * «جوال الجد» empty without it, as it does any word it does not know.
 */
const PEOPLE = new Set(
  list(`
    manager supervisor boss director head chief father mother parent guardian spouse husband wife son daughter child children kid
    dependent dependant brother sister sibling relative kin emergency guarantor sponsor kafeel witness referee partner
    approver approved reviewer reviewed verified doctor physician nurse teacher landlord lessor tenant lessee buyer seller owner
    agent representative delegate deputy lawyer attorney officer signatory companion escort heir inheritor donor
    uncle aunt cousin nephew niece grandfather grandmother grandparent grandson granddaughter grandchild stepfather stepmother
    fiance fiancee bride groom friend colleague coworker neighbour neighbor roommate housemate flatmate classmate
    recipient receiver addressee payee sender beneficiary nominee trustee caregiver carer nanny maid housemaid driver
    coapplicant coborrower cosigner cosignatory introducer testator auditor inspector clerk receptionist registrar coordinator
    مدير مشرف رئيس مسؤول مسئول والد والده والدين اب ابو ام اخ اخت زوج زوجه زوجت ابن ابنه ابناء اولاد طفل اطفال قريب اقارب اقرب
    معال معالين مرافق مرافقين تابع تابعين طوارئ طواري كفيل ضامن شاهد شهود شريك وكيل ولي وصي وريث مستفيد
    عم عمه خال خاله حفيد حفيده خطيب خطيبه صديق صديقه اصدقاء زميل زميله زملاء مستلم مرسل موكل مورث
    سائق عامله خادمه مربيه حاضنه
    مدقق مفتش منسق مختص معتمد مراجع مفوض مخول مندوب ممثل نائب محامي محام طبيب ممرض معلم مدرس مؤجر موجر مستاجر مالك بائع مشتري
  `),
);
/** What a form calls the person who fills it in. Kept in one place: each is theirs alone, and somebody else's with a number after it. */
const SELF = 'applicant borrower passenger traveller traveler member employee staff participant guest visitor customer client student trainee patient candidate requester requestor subscriber insured policyholder cardholder holder registrant attendee volunteer user citizen resident complainant claimant';
const SELF_AR = 'متقدم متقدمه مسافر مسافره موظف موظفه عضو مشارك مشترك مشتركه زائر ضيف عميل عميله طالب طالبه متدرب متدربه مريض مريضه مرشح مستخدم مستخدمه مواطن مواطنه مقيم مقيمه متطوع متطوعه';
/** One of several who ask together: "Applicant 2", "Second passenger", «المتقدم الثاني», «مقدم الطلب المشارك» (a «موظف مشارك» takes part, and is the person). The first is the person. */
const WHO_APPLIES = '(?:ال|لل)?(?:متقدمه?|(?:مقدمه?|صاحبه?) (?:ال)?طلب)';
const ROLE = `(?:${WHO_APPLIES}|${SELF.replaceAll(' ', '|')}|party|person|(?:ال|لل)?(?:${SELF_AR.replaceAll(' ', '|')}|شخص|طرف))`;
const ANOTHER = '(?:co|joint|other|another|additional|second|secondary|third|fourth|fifth|2nd|3rd|4th|5th|(?:ال)?(?:ثاني|ثانيه|ثالث|ثالثه|رابع|رابعه|خامس|خامسه|اخر|اخري|اضافي|اضافيه))';
/** The second on, by number or letter: "Applicant B", «الطرف ب». Not the start of "Applicant e-mail" or "Applicant D.O.B.", nor of "(10 digits)". */
const NUMBERED = '(?:0*(?:[2-9]|[1-9][0-9])(?! (?:digits?|characters?|ارقام|رقما|خانات|خانه|حرف))|two|three|four|ii|iii|iv|[bcfgh]|d(?! o b)|e(?! mail)|[بجد])';
const ONE_OF_SEVERAL = new RegExp(`(?:^| )(?:${ANOTHER} ${ROLE}|${ROLE} (?:${ANOTHER}|(?:no |number |رقم )?${NUMBERED})|${WHO_APPLIES} (?:ال)?(?:مشارك|مشترك)ه?|contact (?:[2-9]|[bc]))(?: |$)`);

/** The one to call about something: «شخص الاتصال», "Billing contact". */
const CONTACT_PERSON = /(^| )((?:ال)?شخص (?:ال|لل)?(?:اتصال|تواصل)|(?:billing|invoice|invoices|payroll|salary) contact)( |$)/;

/** Those people, and the bodies and things a form asks about beside them. */
const OTHERS = new Set([
  ...PEOPLE,
  ...list(`
    supplier vendor contractor subcontractor manufacturer consultant distributor
    school university college hospital clinic insurance insurer department branch project product item party
    previous former last old
    مورد موردين مقاول استشاري موزع مصنع مدرسه جامعه مستشفي عياده تامين قسم اداره فرع مشروع منتج صنف طرف
    سابق سابقه قديم قديمه
  `),
]);
/** The same, in more than one word, found in the label as `labelKey` writes it. */
const OTHER_PHRASES = ['contact person', 'person to contact', 'next of kin', 'صاحب العمل', 'رب العمل', 'رب الاسره'];

/** Words that say a date, a place or a paper's own particulars is asked for, not the number or name itself. */
const PARTICULARS = new Set(list('expiry expiration expires expire valid validity issue issued issuance issuing date place country birth تاريخ انتهاء اصدار صدور مصدر صلاحيه مكان محل بلد جهه دوله ميلاد'));

/**
 * What may stand beside "name", or a bare "ID number", and leave it the
 * person's own. Those words name anything at all — a project, a file, an
 * order — so there it is not enough that no other person is named.
 */
const PLAIN = new Set(
  list(`
    name full complete legal official your my own the of a an in as per on and or with to is it i s be must for this
    english arabic latin language print printed block capital letters please enter write type fill here optional required mandatory
    employee staff applicant candidate customer client member participant student patient visitor guest traveller traveler passenger
    trainee current present requester requestor undersigned holder person personal individual mr mrs ms miss dr
    three four triple quadruple parts shown appears appearing written stated given same exactly match matches matching
    id identity passport card iqama national residence document signature sign title
    number no digit digits text field txt fld form page input box value
    اسم اسمك كامل كامله ثنائي ثلاثي رباعي خماسي موظف موظفه متقدم متقدمه مقدم طلب صاحب صاحبه طالب طالبه عميل عميله مريض مريضه زائر ضيف
    متدرب مرشح عضو مشترك مشارك مسافر موقع ادناه سيد سيده استاذ استاذه حالي حاليه شخص شخصي شخصيه رسمي
    كما حسب في وفق وفقا طبقا هو هي مدون مكتوب من علي او و لغه عربي عربيه انجليزي انجليزيه عربيه خط واضح يرجي كتابه ادخل اكتب
    هويه اقامه جواز سفر بطاقه وطنيه احوال رقم توقيع اختياري مطلوب
  `),
);

/** Details whose words head many others: «نشاط الشركة», "Bank SWIFT code", "Position applied for". Theirs only beside `PLAIN` words. */
const HEADS = new Set<Target>(['employer', 'bank.bank', 'jobTitle']);
/** Phrases that name a number without saying whose or what: see `PLAIN`. */
const VAGUE = new Set(['id number', 'id no', 'idnumber']);
const NAME_WORDS = new Set(['name', 'fullname', 'اسم', 'اسمك']);
/** "Name as in passport", «الاسم حسب الهوية»: the paper says how the name is written; the name is what is asked for. */
const AS_IN = new Set(list('as per in on كما حسب في وفق وفقا طبقا'));

/** A word of a label as it is looked up: without the Arabic letters joined to its front («وللمدير» is «مدير»), or an English plural's s. */
function bare(word: string): string[] {
  const out = [word];
  if (hasArabic(word)) {
    let w = word;
    for (const start of ['و', 'ب', 'ك']) if (w.startsWith(`${start}ال`)) w = w.slice(1);
    if (/^ولل/.test(w)) w = w.slice(1);
    if (w.startsWith('لل')) w = w.slice(2);
    else if (w.startsWith('ال')) w = w.slice(2);
    out.push(w);
    // «والدك», «زوجته»: theirs, whoever it is said to.
    // «رئيسي» is "main", and not "my head".
    if (w.length > 4 && w !== 'رئيسي') out.push(w.replace(/(?:ك|ه|ها|ي|كم|هم)$/u, ''));
  } else if (word.length > 3 && word.endsWith('s')) out.push(word.slice(0, -1));
  return out;
}
/** «ام» is also "or", «اب» a month and «اخ» short: read as a relative only with «ال» before them. */
const NEEDS_THE = new Set(['ام', 'اب', 'اخ', 'ابو', 'عم', 'خال']);
const isOther = (word: string): boolean => (NEEDS_THE.has(word) ? false : bare(word).some((w) => OTHERS.has(w)));
/** Whether these words name a person other than the one filling the form in: a heading that does says whose the places under it are. */
export function namesAnotherPerson(text: string): boolean {
  const key = readKey(text);
  return ONE_OF_SEVERAL.test(key) || CONTACT_PERSON.test(key) || OTHER_PHRASES.some((phrase) => ` ${key} `.includes(` ${phrase} `)) || key.split(' ').some((word) => !NEEDS_THE.has(word) && bare(word).some((w) => PEOPLE.has(w)));
}

/** People a form is named after without being about them: "Doctor visit form", «طلب إجازة - المدير المباشر», «تسجيل مراجع» (a clinic's word for who comes to it). */
const OF_THE_OFFICE = new Set(list('manager supervisor director doctor physician nurse teacher مدير مشرف طبيب ممرض معلم مدرس مراجع'));
/** What a form calls itself, and the places forms come from. */
const FORM_WORDS = new Set(list('form application request registration enrolment enrollment admission visit questionnaire survey permit pass نموذج استماره طلب تسجيل زياره استبيان تصريح سجل'));
const PLACE_WORDS = new Set(list('clinic hospital centre center عياده مستشفي مجمع مركز مستوصف'));
const STAFF = new Set(list('employee staff موظف موظفه'));
const COUNTERS = new Set(list('reception counter hr office استقبال اداره موارد'));
const APPROVAL = /(^| )(approval|approve|authori[sz]ation|recommendation|(?:ال)?(?:موافقه|اعتماد|توصيه|تزكيه))( |$)/;
/**
 * An Arabic title's drawn-out letters are the first to be misread off a
 * scan: «نوذج», «أطلب», and all readings agreeing on «اسقارة». Not «مسجل»,
 * a letter from «سجل», who is somebody; nor any other word that is.
 */
function isMisreadForm(word: string): boolean {
  if (word.length < 4 || !hasArabic(word) || FORM_WORDS.has(word) || OTHERS.has(word) || FILLER.has(word)) return false;
  return /^اس\p{L}{1,4}اره$/u.test(word) || oneLetterApart(word, 'نموذج') || (!word.startsWith('م') && [...FORM_WORDS].some((form) => oneLetterApart(word, form)));
}
const isIn = (words: ReadonlySet<string>, word: string | undefined): boolean => word !== undefined && bare(word).some((w) => words.has(w) || (words === FORM_WORDS && isMisreadForm(w)));

/** The words of one script and the one they are all about: the last in English, up to "for" or "of" ("Clinic doctor", "Doctor visit form"), the first in Arabic («طبيب العيادة», «نموذج زيارة الطبيب»). */
function byScript(text: string): { words: string[]; main: string | undefined }[] {
  // «مندوب مقدم الطلب» is a person, not a request; "Form 12" is a form.
  const words = readKey(text).replace(/(مقدمه?|صاحبه?) الطلب/g, '$1').split(' ').filter((word) => /\p{L}{2}/u.test(word));
  const arabic = words.filter(hasArabic);
  const latin = words.filter((word) => !hasArabic(word));
  const end = latin.findIndex((word, at) => at > 0 && /^(for|of|to|by|from|with|in|at)$/.test(word));
  return [{ words: arabic, main: arabic[0] }, { words: latin, main: (end < 0 ? latin : latin.slice(0, end)).at(-1) }].filter((part) => part.words.length > 0);
}

/**
 * Whose details the title of a page is about: it says what the form is, so
 * "Doctor visit form" says nothing (`null`), and "Emergency contact form"
 * that they may be another person's (`'maybe'`). `undefined` for words that
 * are no title: "Guarantor" at the top of a page heads what is under it, and
 * so does "Clinic doctor", whose main word is the doctor.
 */
export function titleAbout(text: string): 'maybe' | null | undefined {
  const [first = '', ...after] = text.split(/\s[-–—]\s|[|:/،,()]/).filter((part) => part.trim());
  const parts = byScript(first);
  const forms = parts.some((part) => isIn(FORM_WORDS, part.main));
  if (!forms && !parts.some((part) => isIn(PLACE_WORDS, part.main))) return undefined;
  if (parts.some((part) => !isIn(FORM_WORDS, part.main) && !isIn(PLACE_WORDS, part.main) && namesAnotherPerson(part.words.join(' ')))) return undefined;
  // "Clinic - doctor": the place, and then whose part this is.
  if (!forms && namesAnotherPerson(after.join(' '))) return undefined;
  if (!namesAnotherPerson(text)) return null;
  const others = byScript(text).flatMap((part) => part.words).filter((word) => !isIn(OF_THE_OFFICE, word));
  return APPROVAL.test(readKey(text)) || namesAnotherPerson(others.join(' ')) ? 'maybe' : null;
}

/** "Application received by", "To be completed by the office": not "received by 5 March", nor "completed by hand". */
const DONE_BY =
  /(?:^| )(?:received|approved|issued|verified|reviewed|checked|processed|authori[sz]ed|endorsed|completed|filled|for use)(?: in| out)? by(?: (?!\d|the end|hand|cheque|check|cash|card|bank transfer|post|mail|e mail|email|fax|courier|phone|january|february|march|april|may|june|july|august|september|october|november|december|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(.+))?$|(?:^| )من قبل (.+)$/;
const FOR_USE = /(?:^| )(?:use only|for (?:\S+ ){1,2}use|(?:official|office|internal) use)(?: |$)|(?:^| )(?:ل|لل|ال)?(?:استخدام|استعمال) |(?:^| )خاصه? ب/;
/** Whether a heading keeps what follows for whoever takes the form in: "For clinic use", «موظف التسجيل», «لاستخدام العيادة». */
export function headsTheOffice(text: string): boolean {
  const key = readKey(text);
  const by = DONE_BY.exec(key);
  if (by) return !namesTheFiller(by[1] ?? by[2] ?? '');
  // Staff take forms in as well as fill them in: "For staff use only".
  if (FOR_USE.test(key)) return !namesTheFiller(key.replace(/(خاصه?) ب/, '$1 ')) || (/(^| )(use|استخدام|لاستخدام|للاستخدام|لاستعمال|للاستعمال)( |$)/.test(key) && key.split(' ').some((word) => isIn(STAFF, word)));
  return byScript(text).some(({ words, main }) => isIn(STAFF, main) && words.some((word) => [FORM_WORDS, PLACE_WORDS, COUNTERS].some((set) => isIn(set, word))));
}
const FILLER = new Set(list(`${SELF} ${SELF_AR} your my personal شخصي شخصيه`));
/** Whether these words say they are about the person who fills the form in: "Employee name", «اسم المريض», "Your details". */
export function namesTheFiller(text: string): boolean {
  const key = readKey(text);
  // «مقدم الطلب», not «مقدم الخدمة».
  return (/(^| )(مقدمه?|صاحبه?) الطلب( |$)/.test(key) || key.split(' ').some((word) => bare(word).some((w) => FILLER.has(w)))) && !namesAnotherPerson(text);
}

/**
 * What may stand beside a phone, an address or a date of birth and leave it
 * the person's own: which of theirs it is, how it is written, what it is for.
 * Any other word may be somebody — "Uncle mobile", «جوال الكفيل», a name — and
 * no list holds everybody, so a word this does not know leaves the box empty
 * (2026-12-31).
 */
const CONTEXT = new Set(
  list(`
    ${SELF} ${SELF_AR}
    daytime day evening night best stc mobily inside within billing invoice invoices salary payroll riyadh jeddah makkah dammam khobar
    داخل بيت راتب فاتوره فواتير الرياض مكه الدمام الخبر الزامي اجباري
    home house residence residential residing permanent current present mailing postal correspondence main primary preferred active private
    registered registration absher whatsapp sms otp linked local international saudi arabia ksa kingdom area region
    including incl without starting starts begins example eg xxxxxxxx dd mm yy yyyy month year gregorian ad characters character digit
    where can reach we contact details detail information info data mobile phone telephone email mail first 1st one tel cell detailed exact
    live living lives stay based used use receive notifications verification communication
    منزل منزلي سكن سكني اقامه دائم دائمه مراسلات مراسله تواصل اتصال واتساب واتس ابشر مسجل مسجله مرتبط اساسي اساسيه رئيسي رئيسيه
    بدون مع يبدا مثال مثل ارقام خانه خانات حرف يوم شهر سنه ميلادي ميلاديه محلي سعودي سعوديه مملكه منطقه خاص خاصه فعال مفعل
    تفصيلي تفصيل تفصيلا بيانات معلومات جوال هاتف محمول بريد الكتروني نقال اول اولي لديك معك عليه استلام اشعارات رسائل لغرض ام
  `),
);
/** Words that name nobody together and could apart, taken out before the rest is read: how a number is written, whether there is one, what an account is for. */
const ASIDES = /(^| )(country code|international code|area code|مفتاح الدوله|رمز الدوله|المفتاح الدولي|if any|if available|ان وجد|ان وجدت|line 1|for salary transfer|salary transfer|لتحويل الراتب|تحويل الراتب|لايداع الراتب)(?= |$)/g;
/** The person by what they hold. Beside a name they stay: whose account it is, is asked there. */
const HOLDER = /(^| )(policy holder|card holder|(?:ال)?مؤمن له|(?:ال)?مؤمن عليه|صاحب الحساب|صاحبه الحساب|صاحب الوثيقه|صاحب البطاقه)(?= |$)/g;
const inContext = (word: string): boolean => /^(05)?x+$|^05\p{N}*x*$/u.test(word) || bare(word).some((w) => CONTEXT.has(w));

const isPlain = (word: string): boolean => /^\p{N}+$/u.test(word) || word.length === 1 || bare(word).some((w) => PLAIN.has(w));

/** Every phrase of `WORDS`, the longest first. */
const PHRASES: readonly { target: Target; phrase: string }[] = WORDS.flatMap(([target, phrases]) => phrases.map((phrase) => ({ target, phrase }))).sort(
  (a, b) => b.phrase.length - a.phrase.length,
);

/** Details a company has too: "Company address" is the company's. Its CR and VAT numbers are kept as such, and a job is held in one. */
const OF_THE_COMPANY: readonly Target[] = ['crNumber', 'vatNumber', 'jobTitle', 'employeeNo'];

/**
 * How a label reads:
 * - a detail of the person's own (`Target`);
 * - `'other'`: it names somebody or something else, whose detail it is;
 * - `'unsure'`: it holds a word of ours, but asks for something else or
 *   for the name of something this does not know;
 * - `null`: nothing here is known.
 */
export type Reading = Target | 'other' | 'unsure' | null;

/**
 * Reads a label: what the person taught it first, then the known phrases in
 * it, the longest first, and then what is left of it — which decides whose
 * detail is asked for. A field left empty costs a moment; one filled with
 * the wrong person's details may be sent.
 */
export function readLabel(label: string, learned: Readonly<Record<string, Target>>): Reading {
  const taught = own(learned, labelKey(label));
  if (taught) return taught;
  const key = readKey(label);
  if (!key) return null;

  const asksName = key.split(' ').some((word) => bare(word).some((w) => NAME_WORDS.has(w)));
  const said = key.replace(ASIDES, '$1');
  let rest = ` ${asksName ? said : said.replace(HOLDER, '$1')} `.replace(/ +/g, ' ');
  if (ONE_OF_SEVERAL.test(key) || CONTACT_PERSON.test(key)) return 'other';
  if (OTHER_PHRASES.some((phrase) => rest.includes(` ${phrase} `))) return 'other';
  let found: { target: Target; phrase: string }[] = [];
  for (const { target, phrase } of PHRASES) {
    if (!rest.includes(` ${phrase} `)) continue;
    found.push({ target, phrase });
    // A bar, so that words either side of it do not come to read as a phrase.
    rest = rest.replaceAll(` ${phrase} `, ' | ');
  }
  // "Account holder mobile" asks for the mobile: the holder's name went there. A beneficiary may be whoever is paid.
  if (found.length > 1 && found.some((one) => one.phrase === 'beneficiary')) return 'other';
  if (!asksName && found.some((one) => one.target !== 'bank.holder' && one.target !== 'bank.bank')) found = found.filter((one) => one.target !== 'bank.holder');
  const left = rest.split(' ').filter((word) => word !== '' && word !== '|');
  const named = left.some((word) => NAME_WORDS.has(word) || bare(word).some((w) => NAME_WORDS.has(w)));
  // «لقب», "last name", "first name": a part of the name, and My details holds the whole.
  if (named && /(^| )(first|last|middle|family|sur|given|second|الاول|الاخير|الاوسط|العائله|الثاني|الثالث) /.test(`${key} `)) return 'unsure';
  if (left.some(isOther)) return 'other';

  const best = found[0];
  const has = (target: Target) => found.some((one) => one.target === target);
  const asName: Target = hasArabic(label) ? 'nameAr' : 'nameEn';
  if (!best) return !named ? null : left.every(isPlain) ? asName : 'unsure';

  const papers = has('nationalId') || has('passportNo');
  if (named && papers) return left.some((word) => bare(word).some((w) => AS_IN.has(w))) && left.every(isPlain) ? asName : 'unsure';
  if (named && (best.target === 'phone' || best.target === 'phone2' || best.target === 'email')) return 'unsure';

  // Every word is one that leaves it the person's: a name nobody here knows may be anybody's.
  const theirs = left.every((word) => isPlain(word) || inContext(word) || bare(word).some((w) => PARTICULARS.has(w)));
  const particulars = left.some((word) => !inContext(word) && bare(word).some((w) => PARTICULARS.has(w)));
  // «رقم السجل التجاري للشركة»: a company's numbers are asked for as the company's.
  const company = OF_THE_COMPANY.includes(best.target) && left.every((word) => isPlain(word) || inContext(word) || bare(word).some((w) => /^(company|شركه|منشاه|مؤسسه)$/.test(w)));
  if (!theirs && !company) return 'unsure';
  const birth = has('birthDate');
  if (birth) {
    // Kept as a Gregorian date: it is not the answer to a Hijri one.
    if (left.some((word) => /^(hijri|ah|هجري|هجريه|بالهجري|بالهجريه|ه|هـ)$/.test(bare(word).at(-1)!))) return 'unsure';
    // «مكان الميلاد», «مدينة الميلاد»: where, not when.
    const when = left.some((word) => bare(word).includes('تاريخ') || word === 'date');
    return (particulars && !when) || found.some((one) => one.target.startsWith('address.')) ? 'unsure' : 'birthDate';
  }
  if (has('passportExpiry')) return 'passportExpiry';
  if (has('employer') && found.length > 1) {
    const kept = found.find((one) => OF_THE_COMPANY.includes(one.target));
    return kept && !particulars && left.every(isPlain) ? kept.target : found.every((one) => one.target === 'employer') && left.every(isPlain) ? 'employer' : 'unsure';
  }
  if (has('bank.bank') && found.some((one) => !one.target.startsWith('bank.'))) return 'unsure';
  if (best.target === 'passportNo' && left.some((word) => bare(word).some((w) => /^(expiry|expiration|expires?|valid|validity|انتهاء|صلاحيه)$/.test(w)))) return 'passportExpiry';
  if (particulars) return 'unsure';
  if ((VAGUE.has(best.phrase) || HEADS.has(best.target)) && !left.every(isPlain)) return 'unsure';
  return best.target;
}

/**
 * Whether every word of a label is one this knows. Read off a scan, a word
 * may be misread — "Fathcr's mobile" — and the one that is not known may be
 * the one that says whose number is asked for. So may a run of digits:
 * "Contact name" was read "001301 name".
 */
export function readsWhole(label: string): boolean {
  let rest = ` ${readKey(label)} `;
  for (const { phrase } of PHRASES) rest = rest.replaceAll(` ${phrase} `, ' | ');
  return rest.split(' ').every((word) => word === '' || word === '|' || (isPlain(word) && !/^\p{N}{3,}$/u.test(word)));
}

/** Words of a heading about the person's own particulars, whatever part of them. */
const PARTS = new Set(list('job work employment career bank banking education qualification medical health general basic وظيفه وظيفيه عمل بنك بنكي بنكيه تعليم تعليميه مؤهل مؤهلات عامه اساسيه صحيه طبيه'));
/**
 * Words of headings and notes that are about no person: the parts of a form,
 * what is asked for in them, dates, papers. A word that may be somebody stays
 * out ("reference", "approval", "family"), and so does one for a thing with a
 * name or a telephone of its own ("hotel", "course"): under those the person
 * is asked.
 */
const THINGS = new Set(
  list(`
    section part step stage page annex appendix schedule summary overview introduction background purpose reason subject description type kind category
    preference gender sex age marital status social religion skill hobby interest experience history academic professional
    cover letter order purchase money transfer payment pay method fee amount price total cost cash cheque invoice receipt quotation currency quantity size
    disclaimer waiver declaration consent agreement contract term condition privacy policy protection notice note remark comment instruction guideline question answer
    attachment attached attach document copy checklist leave vacation holiday annual sick certificate statement loan rent rental lease subscription subscribe membership account
    booking reservation appointment travel trip journey arrival departure duration period start end time hour new renewal renew update change cancel cancellation replacement
    survey feedback suggestion complaint enquiry inquiry rating satisfaction register welcome thank please all following below above only
    january february march april may june july august september october november december sunday monday tuesday wednesday thursday friday saturday
    date identification visa blood allergy allergies symptom expense claim need cv resume curriculum vitae photo photograph photocopy rev important confidential strictly original draft next last resignation attendance overtime opinion access profile bio biodata
    by filled completed complete submitted submit received considered return field ref serial version tick choose select one apply yes hand
    جزء باب خطوه مرحله صفحه ملحق ملخص نبذه مقدمه غرض سبب اسباب موضوع وصف نوع فئه تفضيلات جنس عمر حاله اجتماعيه ديانه لغه لغات مهاره مهارات خبره خبرات سيره ذاتيه علميه عمليه دراسيه اكاديميه مهنيه ماليه
    غلاف خطاب رساله امر شراء حواله تحويل دفع طريقه سداد رسوم مبلغ قيمه اجمالي ايصال سعر عمله كميه
    اقرار تعهد عقد ايجار اتفاقيه شروط احكام خصوصيه سياسه تنبيه ملاحظه ملاحظات تعليق تعليمات ارشادات سؤال اسئله
    مرفق مرفقات مستند مستندات وثيقه وثائق نسخه مطلوبه اجازه سنويه مرضيه شهاده تعريف قرض تمويل اشتراك عضويه حجز موعد مواعيد جدول
    استلام عهده بخط عن اذن اذونات مدرسيه مدرسي سفر رحله وصول مغادره مده فتره بدايه نهايه وقت ساعه تاريخ تجديد تحديث تعديل الغاء جديد جديده شكوي اقتراح استفسار تقييم رضا
    اولا ثانيا ثالثا رابعا خامسا سادسا سابعا ثامنا علمي عملي مهني دراسي اكاديمي دوره دورات تدريبيه حساب سري غايه هام هامه مهم مهمه صوره صور مباشره استقاله اضطراريه تغيير فتح فصيله دم رايك عزيزي عزيزتي
    قبل يعبا تعبا تفاصيل تعبئه جميع حقول تاليه ادناه اعلاه فقط اختر نعم لا
    يناير فبراير مارس ابريل مايو يونيو يوليو اغسطس سبتمبر اكتوبر نوفمبر ديسمبر محرم صفر رجب شعبان رمضان شوال احد اثنين ثلاثاء اربعاء خميس جمعه سبت
  `),
);
/** Said in more than one word, each of which could head something else. */
const NOTHING_IN_IT =
  /(?<= )(?:(?:other|additional|further) (?:information|info|details|data|notes|comments|remarks)|(?:section|part|step|page|annex|appendix) (?:one|two|three|four|five|[ivx]+)|date and time|end of service|business trip|sign up|permission to leave|(?:ال)?نهايه (?:ال)?خدمه|اخلاء طرف|(?:معلومات|بيانات|تفاصيل|ملاحظات) (?:ال)?(?:اضافيه|اخري)|(?:ال)?(?:قسم|جزء|باب|خطوه|مرحله|صفحه|ملحق) (?:ال)?(?:اولي?|ثاني[ه]?|ثالث[ه]?|رابع[ه]?|خامس[ه]?|سادس[ه]?|سابع[ه]?)|بسم الله الرحمن الرحيم)(?= )/g;
/** A line that says something is read, not a heading. */
const SENTENCE = /(^| )(please|are|is|will|must|should|we|you|have|has|do|does|not|this|us|yourself|يرجي|الرجاء|نامل|يجب|سوف|سيتم|نحن|لا|هل|اذا|هذا|هذه|يتم)( |$)/;

/**
 * Those a form asks about by their part in it, where the person filling it
 * in may be any one of them: the owner's own form, and the tenant's that
 * asks who the owner is. A heading of one is about the person when nobody
 * else on the form could be (`rolesIn`). One line for each, so that "Tenant"
 * beside «المستأجر» is one person.
 */
const PARTIES: readonly ReadonlySet<string>[] = [
  'owner مالك مالكه', 'buyer purchaser مشتري مشتريه', 'tenant lessee renter مستاجر مستاجره', 'donor donator متبرع متبرعه', 'مستفيد مستفيده', 'مراجع مراجعه', 'jobseeker باحثعمل', 'taxpayer مكلف مكلفه', 'tourist سائح سائحه',
  'consumer مستهلك مستهلكه', 'depositor مودع مودعه', 'exhibitor عارض عارضه', 'competitor contestant متسابق متسابقه', 'contributor مساهم مساهمه shareholder stockholder', 'petitioner', 'worker labourer laborer عامل', 'pensioner retiree متقاعد متقاعده',
  'farmer مزارع مزارعه', 'fisher fisherman صياد', 'pilgrim حاج حاجه معتمر معتمره', 'investor مستثمر مستثمره', 'learner', 'debtor مدين', 'inventor مخترع مخترعه', 'author مولف مولفه', 'homeowner', 'entrepreneur',
  'signatory', 'declarant', 'نزيل نزيله', 'مشتكي مشتكيه', 'حاضر حاضره',
].map((words) => new Set(list(words)));
/** The other side of what those sign or ask for. A witness, a manager or whom to call is not: they are there beside anybody. */
const ACROSS = new Set(
  list(`
    seller vendor supplier landlord lessor sponsor kafeel agent representative delegate attorney sender payer payee remitter recipient receiver beneficiary guardian parent party employer company creditor lender heir importer exporter
    بائع بايع مورد موجر مؤجر كفيل وكيل ممثل مندوب مفوض مرسل محول مستلم ولي شركه منشاه مؤسسه دائن وريث طرف
  `),
);
/** Who takes part in something or pays for it, by what it is: "Event participant", «المشارك في الدورة», «المشترك في الخدمة». The thing by itself has a name of its own, which is not the person's. */
const TAKEN_PART_IN = 'program|programme|event|workshop|course|competition|conference|seminar|service|insurance|club';
const WHO_TAKES_PART = 'participants?|attendees?|registrants?|subscribers?|members?';
const TAKES_PART = new RegExp(
  `(?<= )(?:(?:${TAKEN_PART_IN}) (${WHO_TAKES_PART})|(${WHO_TAKES_PART}) (?:in|of|to) (?:the )?(?:${TAKEN_PART_IN})|((?:ال)?(?:مشارك|مشترك)ه?) في (?:ال)?(?:برنامج|فعاليه|ورشه|دوره|مسابقه|مؤتمر|ندوه|نشاط|خدمه|تامين|نادي|نظام|باقه|صندوق)(?: (?:ال)?(?:طبي|صحي|تدريبي)ه?)?)(?= )`,
  'g',
);
/**
 * Words that are ordinary on a form («طلب دورة», "Hospital visit") and with
 * nothing but these others beside them head the thing itself: under
 * «بيانات الدورة» «الاسم» is the course's.
 */
const ITS_OWN = new Set(list('clinic hospital centre center building عياده مستشفي مجمع مركز مستوصف مبني دوره دورات'));
const OF_A_THING = new Set(list('details detail information info data the date schedule required بيانات معلومات تفاصيل تاريخ جدول مطلوبه تدريبيه مهنيه اولي ثانيه ثالثه اولا ثانيا ثالثا رابعا خامسا'));
const headsAThing = (key: string): boolean => {
  const words = key.split(' ').filter((word) => /\p{L}/u.test(word));
  return words.some((word) => isIn(ITS_OWN, word)) && words.every((word) => isIn(ITS_OWN, word) || isIn(OF_A_THING, word));
};
/** A heading as `readKey` has it, with what is said in several words made one or taken out. */
const headKey = (text: string): string =>
  ` ${readKey(text)} `
    .replace(/ job seeker(?= )/g, ' jobseeker')
    .replace(/ (?:ال)?باحثه? عن (?:ال)?عمل(?= )/g, ' باحثعمل')
    .replace(TAKES_PART, '$1$2$3')
    .replace(NOTHING_IN_IT, 'details');
/** «المستفيد» is who a service is for, and on a form with a bank account whoever is paid. */
export const isPaid = (party: number): boolean => PARTIES[party]?.has('مستفيد') === true;
const partyOf = (word: string): number => PARTIES.findIndex((party) => isIn(party, word));

/** The word is one this knows and names nobody. */
const inHeadings = (word: string): boolean => (/^و\p{L}{3}/u.test(word) && inHeadings(word.slice(1))) || word === 'details' || isPlain(word) || inContext(word) || [PARTS, THINGS, FORM_WORDS, PLACE_WORDS].some((set) => isIn(set, word)) || /^(?:ال)?قسم$/.test(word);
/** `key` without the details it names and the ways a form says "you": what is left is looked up word by word. */
function leftOf(key: string): string[] {
  let rest = ` ${key} `.replace(/ (?:ال|لل|ب)?(?:مقدمه?|صاحبه?) الطلب(?= )/g, ' applicant').replace(HOLDER, ' applicant').replace(/ account holder(?= )/g, ' applicant');
  for (const { phrase } of PHRASES) if (!/^(?:beneficiary|account holder|اسم المستفيد)$/.test(phrase)) rest = rest.replaceAll(` ${phrase} `, ' | ');
  return rest.split(' ').filter((word) => word !== '' && word !== '|');
}

/**
 * Everybody a heading or a label says who might be the person filling the
 * form in: `self` for what only they are called, a number for one of
 * `PARTIES`, `across` for the other side.
 */
export function rolesIn(text: string): (number | 'self' | 'across')[] {
  const key = headKey(text);
  const roles = key
    .split(' ')
    .filter((word) => word !== '')
    .flatMap((word): (number | 'self' | 'across')[] => (partyOf(word) >= 0 ? [partyOf(word)] : isIn(ACROSS, word) ? ['across'] : []));
  // «المؤمن له», «صاحب الحساب»: the person, in two words.
  return namesTheFiller(text) || (key.search(HOLDER) >= 0 && !namesAnotherPerson(text)) ? [...roles, 'self'] : roles;
}

/** Whoever signs at the end is the person, whatever they are called there: "Employee declaration", «توقيع مقدم الطلب». */
const SIGNS = /(^| )(?:declaration|acknowledge?ment|undertaking|consent|agreement|signature|(?:و|ال|وال)?(?:اقرار|تعهد|توقيع|موافقه))( |$)/;
/** Who applies, and who is spoken to, is the one with the form in hand. */
const YOU = new Set(list('applicant requester requestor your my personal متقدم شخصي'));
/** One person under two of their names. */
const ALSO: Readonly<Record<string, string>> = { staff: 'employee', client: 'customer', traveler: 'traveller', policyholder: 'holder', cardholder: 'holder', مشترك: 'مشارك' };
const JOINT = 'joint ';
/** Whether two parts of a form that ask for the same may be two people, by what each calls the person (`calledIn`), and the first of them is not plainly the person. */
export function maybeAnother(who: readonly string[], other: readonly string[]): boolean {
  return !who.includes('you') && !other.some((one) => who.includes(one) || who.includes(one.replace(JOINT, '')));
}
/**
 * What a heading or a label calls the person: "Patient", "Insured",
 * «موظف»; `you` where it can be nobody but them. Each is theirs on a form
 * that has one of them. A form that asks the same of two is asking about two
 * people, or of one twice, and does not say which.
 */
export function calledIn(text: string): string[] {
  if (namesAnotherPerson(text) || SIGNS.test(readKey(text))) return [];
  const key = headKey(text)
    .replace(/ (?:ال|لل|ب)?(?:مقدمه?|صاحبه?) الطلب(?= )/g, ' applicant')
    .replace(HOLDER, (phrase) => (/مؤمن/.test(phrase) ? ' insured' : ' holder'));
  const called = key.split(' ').flatMap((word) => {
    const one = bare(word).find((form) => FILLER.has(form))?.replace(/ه$/, '');
    return one === undefined ? [] : [YOU.has(one) ? 'you' : (ALSO[one] ?? one)];
  });
  // «صاحب الحساب المشترك»: with the account's first holder on the form too, he is the second. By itself it may be the person.
  const joint = called.length > 1 && called.at(-1) === 'مشارك';
  return joint ? called.slice(0, -1).map((one) => JOINT + one) : [...new Set(called)];
}
const BESIDE_A_PARTY = new Set(list('details detail information info data name contact address the current registered of and بيانات معلومات تفاصيل اسم عنوان تواصل اتصال حالي حاليه'));
/** The bank's own, not the person at it: "Buyer bank details" are the buyer's. */
const OF_THE_BANK = / bank (?:owner|signatory) | (?:ال)?مالكه? (?:ال)?بنك /;
/** The one of `PARTIES` a heading is about, and nothing else: "Owner details", not "Owner's agent", "Buyer 2", "Social worker" or «المراجع الداخلي». */
export function headsAParty(text: string): number | null {
  if (OF_THE_BANK.test(headKey(text))) return null;
  const words = leftOf(headKey(text));
  const parties = new Set(words.map(partyOf).filter((party) => party >= 0));
  return parties.size === 1 && words.every((word) => partyOf(word) >= 0 || isIn(BESIDE_A_PARTY, word)) ? [...parties][0]! : null;
}

/** «صاحب المنزل», «مقدم الخدمة»: somebody, by what they own or give. «مقيم الطلب» weighs it, and is no resident. */
const BY_WHAT = /(^| )(?:و|لل|ال)?(?:صاحبه?|مقدمه?|حامله?) |(^| )(?:ال)?مقيمه? (?:ال)?(?:طلب|نموذج|استماره)( |$)/;
/** "Bank staff", «موظف الاستلام»: who works there takes the form in. */
const STAFF_OF = /(^| )(bank|banking|medical|health|academic|education|(?:ال)?(?:بنك|طبيه?|صحيه?|تعليم|استلام))( |$)/;
/** "Pay to", «صورة إلى»: a name comes after. "Work contact" is somebody there. "The bank" has a name and a telephone. */
const NOT_THEM = /(^| )(?:to|الي)$|^(?:the )?bank$|^(?:ال)?بنك$|(^| )guest house( |$)|(?:^| )(?!(?:main|primary|preferred|personal|your|my|of|to|and) )\S+ contact$/;
/** Words in a heading. */
const SHORT = 4;
/** A web address or a form's own number, "HR-FM-01": nothing to read. */
const NO_WORDS = /^\s*(?:\S*(?:www\.|https?:|@)\S*|(?=\S*\d)[A-Z0-9]+(?:[-/.][A-Z0-9]+)+)\s*$/;
/**
 * Whether a heading holds a word this does not know, which may be whom it is
 * about: "Notary", «أمين الصندوق», "Nanny details", a name. No list has
 * every trade, so it is the ordinary words that are listed, and the person is
 * asked about what is under any other (2026-12-31).
 */
export function headsAnUnknown(text: string): boolean {
  const key = headKey(text).trim();
  const details = /(^| )(details|detail|information|info|data|particulars|بيانات|معلومات)( |$)/.test(key);
  if ((!details && SENTENCE.test(key)) || /^(?:other|اخري)$/.test(key) || NO_WORDS.test(text) || /[?؟]|^\s*(?:about|عن)\s/i.test(text)) return false;
  if (NOT_THEM.test(key) || (STAFF_OF.test(key) && key.split(' ').some((word) => isIn(STAFF, word)))) return true;
  if (headsAThing(key)) return true;
  const words = leftOf(key);
  // A longer line is something to read, but for "Name and signature of the approving authority".
  if (!details && key.split(' ').filter((word) => /\p{L}{2}/u.test(word)).length > SHORT && !/^(?:name|signature|(?:ال)?اسم|(?:ال)?توقيع) /.test(key)) return false;
  return BY_WHAT.test(words.join(' ')) || (words.some((word) => partyOf(word) >= 0) && headsAParty(text) === null) || words.some((word) => word !== 'particulars' && partyOf(word) < 0 && !isIn(COMPANY, word) && !inHeadings(word));
}

const COMPANY = new Set(list('employer company organization organisation establishment شركه منشاه مؤسسه جهه'));
/** Whether a heading is about where the person works: «بيانات جهة العمل», "Company information". What My details holds of it is theirs, the rest is asked. */
export function headsTheCompany(text: string): boolean {
  const key = readKey(text);
  if (titleAbout(text) !== undefined || SENTENCE.test(key) || headsAnUnknown(text)) return false;
  return key.split(' ').some((word) => isIn(COMPANY, word)) || / مكان (ال)?عمل /.test(` ${key} `);
}

/** What the name of a company, a school or a ministry ends with in English and begins with in Arabic. */
const BODIES = new Set(list('company corporation corp group est establishment llc ltd bank university college school institute academy ministry municipality foundation association club شركه مؤسسه مجموعه بنك مصرف جامعه كليه مدرسه معهد اكاديميه وزاره هيئه امانه بلديه جمعيه نادي'));
/** Beside those they say which one is asked about: "Insurance company", «شركة التأمين». */
const WHICH = new Set(list('insurance training shipping contracting contractor host parent sister partner client sending receiving issuing تامين تدريب شحن مقاولات مستفيده مشغله ناقله منفذه'));
/** Known words that a name of one is made of. */
const NAMED_BY = new Set(list('riyadh jeddah makkah dammam khobar saudi arabia national health education medical general رياض جده مكه دمام خبر سعوديه وطنيه وطني صحه تعليم عامه عام'));
/** Part of one: "Insurance department", «إدارة الموارد البشرية». */
const OFFICES = new Set(list('department division directorate administration deanship اداره عماده قطاع'));
/** The name of whoever made the form, over its title or in place of one. */
export function isLetterhead(text: string): boolean {
  if (namesAnotherPerson(text)) return false;
  if (byScript(text).some(({ words, main }) => words.length > 1 && isIn(OFFICES, main))) return true;
  return byScript(text).some(({ words, main }) => isIn(BODIES, main) && words.some((word) => !isIn(BODIES, word) && (!inHeadings(word) || isIn(NAMED_BY, word))) && !words.some((word) => (isOther(word) && !isIn(BODIES, word)) || isIn(WHICH, word)));
}

/** Every word of the phrases above and of `PLAIN`, long enough that one letter does not make it another. */
const KNOWN_WORDS: readonly string[] = [...new Set([...PHRASES.flatMap(({ phrase }) => phrase.split(' ')), ...PLAIN])].filter((word) => word.length >= 4);

/** Ways to put a label right that are tried: more of them, and it is too far gone to guess. */
const MAX_GUESSES = 20;

/** Whether two words are one letter apart: one changed, missing or too many. */
function oneLetterApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return Math.max(a.length, b.length) - start - end === 1;
}

/**
 * A label read off a scan with a letter wrong, as it most likely is on the
 * paper — «رقم الحوية» is «رقم الهوية» — or `null`: when a word is more than
 * a letter away from every word this knows, is as near to two of them, or is
 * as near to one that names somebody else. It is a guess: what comes of it
 * is shown to the person, never ticked for them.
 */
export function nearestLabel(label: string): string | null {
  if (readsWhole(label)) return null;
  let phrases = ` ${labelKey(label)} `;
  for (const { phrase } of PHRASES) phrases = phrases.replaceAll(` ${phrase} `, ' | ');
  const unknown = new Set(phrases.split(' ').filter((word) => word !== '' && word !== '|' && !isPlain(word)));
  let guesses: string[][] = [[]];
  for (const word of label.trim().split(/\s+/)) {
    const key = labelKey(word);
    let near = [word];
    if (unknown.has(key) && !KNOWN_WORDS.includes(key)) {
      if (key.length < 3 || isOther(key)) return null;
      // As near to somebody else's word, with its «ال» or without.
      if ([...OTHERS].some((other) => other.length >= 4 && bare(key).slice(0, 2).some((w) => oneLetterApart(w, other)))) return null;
      near = KNOWN_WORDS.filter((known) => oneLetterApart(key, known));
      // The lists are written without the taa marbuta; a label is not.
      if (/ة[^\p{L}]*$/u.test(word)) near = near.map((known) => (known.endsWith('ه') ? `${known.slice(0, -1)}ة` : known));
    }
    guesses = guesses.flatMap((guess) => near.map((one) => [...guess, one]));
    if (guesses.length === 0 || guesses.length > MAX_GUESSES) return null;
  }
  // «الرم البريدي» is as near to «الرقم» as to «الرمز»: only one of them makes a label.
  const known = guesses.map((guess) => guess.join(' ')).filter((guess) => {
    const reading = readLabel(guess, {});
    return readsWhole(guess) && reading !== null && reading !== 'other' && reading !== 'unsure';
  });
  return known.length === 1 ? known[0]! : null;
}

/**
 * The detail of the person's own a form label asks for: a plain "name" is
 * the Arabic name under an Arabic label and the English one under an
 * English label. `null` when it asks for none, or for somebody else's.
 */
export function targetFor(label: string, learned: Readonly<Record<string, Target>>): Target | null {
  const reading = readLabel(label, learned);
  return reading === 'other' || reading === 'unsure' ? null : reading;
}

export interface FieldToFill extends Box {
  name: string;
  label: string;
  current: string;
  /** The field's own hint in the file, when it has one. */
  tooltip?: string;
  /** What stands over it says it may be about somebody else. */
  asked?: boolean;
}

/** A field's name as words: `fullName`, `mobile_no` and `ID.Number` read as their labels would. */
export const nameWords = (name: string): string => name.replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2');

/**
 * The detail a form field asks for, read from the words printed beside it,
 * then its hint in the file, then its own name: many forms print no label
 * a program can pair with the box, but name the box `email` or `mobile_no`.
 *
 * Any of the three naming somebody else settles it: a box labelled "Phone"
 * and named `emergency_phone` is not the person's. And words that are there
 * but ask for something else are believed over the box's name.
 */
export function fieldTarget(field: Pick<FieldToFill, 'name' | 'label' | 'tooltip'>, learned: Readonly<Record<string, Target>>): Target | null {
  const sources = [field.label, field.tooltip ?? '', nameWords(field.name)].filter((words) => words.trim() !== '');
  const taught = own(learned, labelKey(field.label));
  if (taught) return taught;
  const readings = sources.map((words) => readLabel(words, learned));
  if (readings.includes('other')) return null;
  const first = readings.find((reading) => reading !== null);
  return first && first !== 'unsure' && first !== 'other' ? first : null;
}

export interface Proposal {
  field: string;
  target: Target;
  value: string;
  /** Shown and not ticked: it may be somebody else's. */
  asked?: boolean;
}

/**
 * The values a profile gives a form's fields, by their labels alone — no
 * model, nothing sent. A plain name falls back to the other language's when
 * the profile has only that one. Fields already holding a value are left be.
 * Each value is written as its box takes it (`fit.ts`); one too long for it
 * comes back whole, to be shown and not filled (`tooLong`).
 */
export function proposeFill(fields: readonly FieldToFill[], profile: WalletProfile, learned: Readonly<Record<string, Target>>): Proposal[] {
  const out: Proposal[] = [];
  for (const field of fields) {
    if (field.current.trim()) continue;
    // A label that is no known detail may be one of the person's own, kept under that label.
    const own = labelKey(field.label || field.tooltip || '');
    const custom = own ? profile.custom.find((c) => c.value.trim() && labelKey(c.label) === own) : undefined;
    const target = fieldTarget(field, learned) ?? (custom ? (`custom.${custom.label}` as Target) : null);
    if (!target) continue;
    let value = valueOf(profile, target);
    if (!value && target === 'nameAr') value = valueOf(profile, 'nameEn');
    if (!value && target === 'nameEn') value = valueOf(profile, 'nameAr');
    if (field.hijri && (target === 'birthDate' || target === 'passportExpiry')) continue;
    if (value) out.push({ field: field.name, target, value: fitted(value, field), ...(field.asked ? { asked: true } : {}) });
  }
  return out;
}

/**
 * Learn from a filled form: the values in it that the profile does not hold
 * yet, each with the detail its label reads as. Nothing is saved here; the
 * person approves each one.
 */
export function newDetails(fields: readonly FieldToFill[], profile: WalletProfile, learned: Readonly<Record<string, Target>>): Proposal[] {
  const out: Proposal[] = [];
  const seen = new Set<Target>();
  for (const field of fields) {
    const shown = field.current.trim();
    if (!shown) continue;
    const target = fieldTarget(field, learned);
    if (!target || seen.has(target)) continue;
    // What was put there from the profile, written as the box takes it, is not new.
    if (shown === fitted(valueOf(profile, target), field)) continue;
    const value = field.datePattern ? dateFrom(shown, field.datePattern) : shown;
    if (valueOf(profile, target) === value) continue;
    seen.add(target);
    out.push({ field: field.name, target, value: value.slice(0, LIMITS.value), ...(field.asked ? { asked: true } : {}) });
  }
  return out;
}

/** The profile with `value` saved as `target` (a new first address or bank account when there is none). */
export function withValue(profile: WalletProfile, target: Target, value: string): WalletProfile {
  const v = value.slice(0, LIMITS.value);
  if ((DETAIL_KEYS as readonly string[]).includes(target)) return { ...profile, details: { ...profile.details, [target]: v } };
  const [kind, part] = target.split('.', 2) as [string, string];
  if (kind === 'address') {
    const [first = emptyAddress(), ...rest] = profile.addresses;
    return { ...profile, addresses: [{ ...first, [part]: v }, ...rest] };
  }
  if (kind === 'bank') {
    const [first = emptyBank(), ...rest] = profile.banks;
    return { ...profile, banks: [{ ...first, [part]: v }, ...rest] };
  }
  const label = target.slice('custom.'.length);
  const custom = profile.custom.some((c) => c.label === label)
    ? profile.custom.map((c) => (c.label === label ? { label, value: v } : c))
    : [...profile.custom, { label, value: v }].slice(0, LIMITS.custom);
  return { ...profile, custom };
}

/** Remembers that `label` means `target`, the oldest lesson giving way past the limit. */
export function learnLabel(wallet: Wallet, label: string, target: Target): Wallet {
  const key = labelKey(label);
  if (!key) return wallet;
  const entries = Object.entries(wallet.labels).filter(([k]) => k !== key);
  entries.push([key, target]);
  return { ...wallet, labels: Object.fromEntries(entries.slice(-LIMITS.labels)) };
}

/** What a chat message saying "remember …" asks to remember, or null. */
export function rememberRequest(text: string): string | null {
  const match = /^\s*(?:remember(?:\s+that)?|please remember(?:\s+that)?|تذك[ّ]?ر(?:\s+أن[ّ]?)?|احفظ(?:\s+أن[ّ]?)?)\s*[:：،,-]?\s+([\s\S]+)$/iu.exec(text);
  const fact = match?.[1]?.trim();
  return fact ? fact.slice(0, LIMITS.fact) : null;
}

export function addFact(wallet: Wallet, text: string, source: MemoryFact['source']): Wallet {
  const clean = text.trim().slice(0, LIMITS.fact);
  if (!clean || wallet.memory.some((fact) => fact.text === clean)) return wallet;
  const memory = [...wallet.memory, { id: newId(), text: clean, source, at: Date.now() }].slice(-LIMITS.memory);
  return { ...wallet, memory };
}
