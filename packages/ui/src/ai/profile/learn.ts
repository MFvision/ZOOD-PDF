import { own } from '../../core/own';
import { LIMITS, fieldTarget, labelKey, targetFor, valueOf, withValue } from './wallet';
import { dateFrom, fitted } from './fit';
import type { Box } from './fit';
import type { Target, Wallet, WalletProfile } from './wallet';

/**
 * ZOOD learns who the person is, without being told twice: from what they
 * type into a form, from what they say of themselves in the chat, and from
 * documents they point it at. Everything here only *proposes*: a list of
 * details, each with the place in My details it would go to, for the person
 * to tick and save in one tap. Nothing is kept until they do, nothing leaves
 * the device, and no model is asked: labels and shapes alone decide.
 *
 * What is never proposed, whatever the label beside it: a password or a
 * code, a payment card's number, date or security code, and a signature.
 */

/* ------------------------------------------------------ what is never kept */

/** Labels of things that are never remembered, as `labelKey` writes them: found as whole words. */
const PRIVATE_WORDS: readonly string[] = [
  // passwords and one-time codes
  'password', 'passcode', 'pass word', 'pwd', 'pin', 'pin code', 'otp', 'verification code', 'security code', 'secret', 'secret answer',
  'كلمه المرور', 'كلمه السر', 'الرقم السري', 'رقم سري', 'رمز التحقق', 'رمز الدخول', 'الرمز السري', 'رمز الامان',
  // payment cards
  'card number', 'card no', 'credit card', 'debit card', 'cvv', 'cvc', 'cvv2', 'cvc2', 'card expiry', 'valid thru', 'mm yy', 'mm yyyy',
  'رقم البطاقه', 'بطاقه الائتمان', 'بطاقه ائتمان', 'بطاقه ائتمانيه', 'البطاقه الائتمانيه', 'بطاقه مدي', 'تاريخ انتهاء البطاقه', 'رمز الحمايه',
  // signatures
  'signature', 'sign', 'signed', 'sign here', 'initials', 'stamp', 'التوقيع', 'توقيع', 'الامضاء', 'امضاء', 'الختم', 'ختم',
];

/** Labels whose value belongs to that one form, not to the person: never worth remembering. */
const PASSING_WORDS: readonly string[] = [
  'date', 'today', 'todays date', 'time', 'amount', 'total', 'subtotal', 'quantity', 'qty', 'price', 'notes', 'note', 'remarks', 'comments', 'comment', 'reason', 'description', 'subject', 'reference', 'ref', 'invoice number', 'invoice no', 'order number', 'order no', 'request number', 'serial', 'no', 'expiry date', 'expiration date',
  'التاريخ', 'تاريخ', 'تاريخ اليوم', 'الوقت', 'المبلغ', 'مبلغ', 'الاجمالي', 'المجموع', 'الكميه', 'السعر', 'ملاحظات', 'الملاحظات', 'ملاحظه', 'السبب', 'الوصف', 'الموضوع', 'المرجع', 'رقم الفاتوره', 'رقم الطلب', 'رقم المعامله', 'م', 'تاريخ الانتهاء',
];

function hasWord(key: string, words: readonly string[]): boolean {
  const padded = ` ${key} `;
  return words.some((word) => padded.includes(` ${word} `));
}

/** Arabic-Indic and Persian digits as 0–9: a number typed on an Arabic keyboard is the same number. */
export function latinDigits(text: string): string {
  return text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

const digitsOf = (text: string): string => latinDigits(text).replace(/\D/g, '');

/** A payment card's number by its shape: 13 to 19 digits that pass the Luhn check, grouped or not. */
export function looksLikeCard(value: string): boolean {
  const text = latinDigits(value).trim();
  if (!/^[\d\s-]{13,23}$/.test(text)) return false;
  const digits = text.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

/** A field that is never remembered, by any of the words it goes by. */
export function isPrivate(words: readonly string[]): boolean {
  return words.some((one) => one.trim() !== '' && hasWord(labelKey(one), PRIVATE_WORDS));
}

/* ------------------------------------------------------ the shape of values */

const hasArabic = (text: string) => /[؀-ۿ]/.test(text);
const hasLatin = (text: string) => /[A-Za-z]/.test(text);

export const isEmail = (value: string): boolean => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
/** A Saudi mobile number, as people write it: 05XXXXXXXX, 5XXXXXXXX, +9665XXXXXXXX, 009665XXXXXXXX. */
export const isSaudiMobile = (value: string): boolean => /^(?:\+?966|00966|0)?5\d{8}$/.test(latinDigits(value).replace(/[\s().-]/g, ''));
/** A Saudi IBAN: SA, two check digits and 20 more letters or digits (22 after the SA), spaced or not. */
export const isSaudiIban = (value: string): boolean => /^SA\d{2}[A-Z0-9]{20}$/.test(latinDigits(value).replace(/\s/g, '').toUpperCase());
/** A national ID (starts with 1) or an Iqama number (starts with 2): ten digits. */
export const isSaudiId = (value: string): boolean => /^[12]\d{9}$/.test(latinDigits(value).replace(/\s/g, ''));

/** Whether `value` has the shape `target` takes: a wrong shape is still offered, but not ticked. */
export function fitsTarget(target: Target, value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  const digits = digitsOf(text);
  switch (target) {
    case 'email':
      return isEmail(text);
    case 'phone':
    case 'phone2':
      return /^[+\d\s().-]+$/.test(latinDigits(text)) && digits.length >= 7 && digits.length <= 15;
    case 'nationalId':
      return isSaudiId(text);
    case 'bank.iban':
      return /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(latinDigits(text).replace(/\s/g, '').toUpperCase());
    case 'crNumber':
      return /^\d{10}$/.test(latinDigits(text).replace(/\s/g, ''));
    case 'vatNumber':
      return /^\d{15}$/.test(latinDigits(text).replace(/\s/g, ''));
    case 'address.postcode':
      return /^\d{5}$/.test(latinDigits(text));
    case 'address.building':
    case 'address.additional':
      return /^\d{1,5}$/.test(latinDigits(text));
    case 'birthDate':
    case 'passportExpiry':
      return digits.length >= 4;
    case 'passportNo':
    case 'employeeNo':
      return /^[\p{L}\p{N}\s/-]{3,20}$/u.test(text) && digits.length > 0;
    case 'nameAr':
    case 'nameEn':
    case 'bank.holder':
      return text.length >= 2 && digits.length === 0;
    default:
      return true;
  }
}

/* ------------------------------------------------------- learning from forms */

/** A value the person typed into a form field. */
export interface TypedField extends Box {
  /** The field's name in the file. */
  name: string;
  /** The words printed beside it. */
  label: string;
  tooltip?: string;
  /** What stands over it says it may be about somebody else. */
  asked?: boolean;
  value: string;
}

/** One line of the "Remember these?" card. */
export interface Lesson {
  /** What it is told apart by in the card: a field's name, or a detail from a document or the chat. */
  id: string;
  /** The words the person reads for it: the form's own label. */
  label: string;
  target: Target;
  value: string;
  /** Ticked from the start: the label is a known detail, the value has its shape, and nothing is replaced. */
  confident: boolean;
  /** What My details holds there now, when this would replace it. */
  replaces: string;
  /** The key its value is kept under in the history, and the key "never" is said for. */
  key: string;
}

/** As compared: a number is the same number however it is spaced or whichever digits it is typed in. */
const plain = (value: string): string => {
  const text = latinDigits(value).replace(/\s+/g, ' ').trim().toLowerCase();
  const bare = text.replace(/[\s().-]/g, '');
  return /^\+?[\da-z]*\d{6,}[\da-z]*$/.test(bare) ? bare : text;
};
const same = (a: string, b: string): boolean => plain(a) === plain(b);

/** A label as a custom detail's name: without its colon or its star, and short enough to keep. */
export function customLabel(label: string): string {
  return label
    .replace(/[:：*＊]+\s*$/u, '')
    .replace(/^\s*[*＊]+/u, '')
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITS.name)
    .trim();
}

/** The key a field's "never" and its typed history are kept under: its detail, or its label. */
export function historyKey(field: Pick<TypedField, 'name' | 'label' | 'tooltip'>, learned: Readonly<Record<string, Target>>): string {
  const target = fieldTarget({ name: field.name, label: field.label, tooltip: field.tooltip }, learned);
  if (target && !target.startsWith('custom.')) return `@${target}`;
  return labelKey(field.label || field.tooltip || '');
}

/** A name written in the other script goes to the other name: an English name under «الاسم» is still the English name. */
function nameByScript(target: Target, value: string): Target {
  if (target === 'nameAr' && hasLatin(value) && !hasArabic(value)) return 'nameEn';
  if (target === 'nameEn' && hasArabic(value) && !hasLatin(value)) return 'nameAr';
  return target;
}

/**
 * What a form the person typed into can teach: for each typed value, the
 * detail its label reads as — or, for a label that is no known detail, a
 * detail of its own under the form's label — unless My details holds that
 * value already, the person said "never" for that field, or it is a thing
 * never kept (`isPrivate`, `looksLikeCard`) or a passing one (a date, an
 * amount). Each detail once; a known, well-shaped, new one is ticked.
 */
export function lessonsFromForm(typed: readonly TypedField[], profile: WalletProfile, wallet: Pick<Wallet, 'labels' | 'never' | 'history'>): Lesson[] {
  const out: Lesson[] = [];
  const seen = new Set<string>();
  for (const field of typed) {
    const shown = field.value.replace(/\s+/g, ' ').trim();
    const value = field.datePattern ? dateFrom(shown, field.datePattern) : shown;
    if (!value || value.length > LIMITS.value) continue;
    const words = [field.label, field.tooltip ?? '', field.name.replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2')];
    if (isPrivate(words) || looksLikeCard(value)) continue;
    const key = historyKey(field, wallet.labels);
    if (key && wallet.never.includes(key)) continue;
    const found = fieldTarget({ name: field.name, label: field.label, tooltip: field.tooltip }, wallet.labels);
    let target: Target;
    let known = false;
    if (found) {
      target = nameByScript(found, value);
      known = true;
    } else {
      const label = customLabel(field.label || field.tooltip || '');
      // A field with no words of its own (`Text2`) says nothing about what it holds.
      if (!label || !/\p{L}/u.test(label) || hasWord(labelKey(label), PASSING_WORDS)) continue;
      target = `custom.${label}`;
      if (target.length > 60) continue;
    }
    if (seen.has(target)) continue;
    const holds = valueOf(profile, target);
    if (holds && (same(holds, value) || same(fitted(holds, field), shown))) continue;
    seen.add(target);
    out.push({
      id: field.name,
      label: field.label || field.tooltip || field.name,
      target,
      value,
      confident: known && !field.asked && holds === '' && fitsTarget(target, value),
      replaces: holds,
      key,
    });
  }
  return out;
}

/** `value` kept as typed before under `key`, newest first, the oldest giving way. */
export function withHistory(wallet: Wallet, key: string, value: string): Wallet {
  const clean = value.trim().slice(0, LIMITS.historyValue);
  if (!key || !clean || value.trim().length > LIMITS.historyValue) return wallet;
  const before = own(wallet.history, key) ?? [];
  const values = [clean, ...before.filter((one) => !same(one, clean))].slice(0, LIMITS.historyValues);
  const entries = Object.entries(wallet.history).filter(([k]) => k !== key);
  entries.push([key, values]);
  return { ...wallet, history: Object.fromEntries(entries.slice(-LIMITS.history)) };
}

/** The person said never to offer this field again. */
export function withNever(wallet: Wallet, key: string): Wallet {
  if (!key || wallet.never.includes(key)) return wallet;
  return { ...wallet, never: [...wallet.never, key].slice(-LIMITS.never) };
}

/** The Wallet with the chosen lessons saved in `profileId`'s profile, each also kept in the typed history. */
export function withLessons(wallet: Wallet, profileId: string, lessons: readonly Lesson[]): Wallet {
  const profile = wallet.profiles.find((one) => one.id === profileId) ?? wallet.profiles[0];
  if (!profile) return wallet;
  const kept = lessons.reduce<WalletProfile>((p, lesson) => withValue(p, lesson.target, lesson.value), profile);
  const next: Wallet = { ...wallet, profiles: wallet.profiles.map((one) => (one.id === profile.id ? kept : one)) };
  return lessons.reduce((w, lesson) => withHistory(w, lesson.key, lesson.value), next);
}

/**
 * What to offer in an empty field when it takes the focus, as a browser
 * does: what My details holds for it, then what was typed there before.
 */
export function suggestionsFor(field: Pick<TypedField, 'name' | 'label' | 'tooltip'>, profile: WalletProfile, wallet: Pick<Wallet, 'labels' | 'history'>): string[] {
  if (isPrivate([field.label, field.tooltip ?? '', field.name])) return [];
  const out: string[] = [];
  const add = (value: string) => {
    if (value.trim() && !out.some((one) => same(one, value))) out.push(value.trim());
  };
  const target = fieldTarget({ name: field.name, label: field.label, tooltip: field.tooltip }, wallet.labels);
  if (target) add(valueOf(profile, target));
  const custom = customLabel(field.label || field.tooltip || '');
  if (!target && custom) add(valueOf(profile, `custom.${custom}`));
  const key = historyKey(field, wallet.labels);
  for (const value of (key && own(wallet.history, key)) || []) add(value);
  return out.slice(0, 4);
}

/** A value as the card shows it: an ID, a passport or an IBAN with only its last four characters readable. */
export function shown(target: Target, value: string): string {
  if (target !== 'nationalId' && target !== 'passportNo' && target !== 'bank.iban') return value;
  const text = value.trim();
  return text.length <= 4 ? text : `${'•'.repeat(Math.min(6, text.length - 4))}${text.slice(-4)}`;
}

/* -------------------------------------------------------- learning from talk */

export interface Said {
  target: Target;
  value: string;
  /** The person asked for it to be kept ("remember that …", «احفظ …»): no card is needed. */
  asked: boolean;
}

/** «رقم جوالي», «ايميلي», «اسمي»: a detail said as one's own, as `labelKey` writes it. The longest wins. */
const MINE_AR: readonly [Target | 'name', readonly string[]][] = [
  ['name', ['اسمي', 'اسمي الكامل', 'اسمي هو', 'انا اسمي']],
  ['phone', ['رقم جوالي', 'جوالي', 'رقمي', 'رقم هاتفي', 'هاتفي', 'رقم موبايلي', 'موبايلي', 'رقم الجوال حقي', 'رقم تواصلي']],
  ['email', ['ايميلي', 'بريدي', 'بريدي الالكتروني', 'الايميل حقي']],
  ['nationalId', ['رقم هويتي', 'هويتي', 'رقم اقامتي', 'اقامتي', 'رقم الهويه حقي', 'رقم سجلي المدني']],
  ['passportNo', ['رقم جوازي', 'جوازي', 'رقم جواز سفري']],
  ['bank.iban', ['ايباني', 'رقم ايباني', 'الايبان حقي', 'رقم حسابي', 'حسابي البنكي', 'رقم حسابي البنكي']],
  ['bank.bank', ['بنكي']],
  ['nationality', ['جنسيتي']],
  ['birthDate', ['تاريخ ميلادي', 'ميلادي']],
  ['jobTitle', ['وظيفتي', 'مسماي الوظيفي', 'مهنتي']],
  ['employeeNo', ['رقمي الوظيفي']],
  // Not «أعمل في …»: that is as often a department («أعمل في المشتريات») as an employer.
  ['employer', ['جهه عملي', 'شركتي', 'اعمل لدي', 'انا اعمل لدي', 'مكان عملي']],
  ['address.text', ['عنواني', 'عنواني الوطني']],
  ['address.city', ['مدينتي', 'اسكن في', 'انا اسكن في', 'ساكن في']],
  ['address.district', ['حيي']],
  ['crNumber', ['سجلي التجاري', 'رقم سجلي التجاري']],
  ['vatNumber', ['رقمي الضريبي']],
];

const REMEMBER = /^\s*(?:please\s+)?(?:remember|note|save)(?:\s+that)?\s*[:,،-]?\s+|^\s*(?:تذك[ّ]?ر|احفظ|سج[ّ]?ل)(?:\s+(?:أن[ّ]?|ان|عندك))?\s*[:,،-]?\s+/iu;

const tidy = (value: string): string =>
  value
    .replace(/^[\s:：=،,-]+/u, '')
    .replace(/[\s.،,؛;!؟?]+$/u, '')
    .trim()
    .slice(0, LIMITS.value);

function nameTarget(value: string): Target {
  return hasArabic(value) ? 'nameAr' : 'nameEn';
}

/**
 * A detail the person states about themselves in the chat — "my mobile is
 * 0551234567", "my name is …", «اسمي …», «رقم جوالي …» — with the place it
 * goes to. Only a short, plain statement is read as one; a question, or a
 * sentence that goes on about something else, is not. `null` otherwise.
 */
export function saidDetail(text: string): Said | null {
  const whole = text.trim();
  if (!whole || whole.length > 200 || /[?؟\n]/.test(whole)) return null;
  const asked = REMEMBER.test(whole);
  const rest = whole.replace(REMEMBER, '').trim();

  // English: "my <detail> is <value>", "my <detail>: <value>".
  const mine = /^my\s+(.{2,40}?)\s*(?:\s+is\s+|\s*[:=]\s*)(.+)$/iu.exec(rest);
  if (mine) {
    const what = mine[1]!.trim();
    const value = tidy(mine[2]!);
    if (!value || isPrivate([what]) || looksLikeCard(value)) return null;
    if (/^(?:full\s+)?name$/i.test(what)) return /\d/.test(value) ? null : { target: nameTarget(value), value, asked };
    const target = targetFor(what, {});
    if (target && fitsTarget(target, value)) return { target, value, asked };
    return null;
  }
  // Not "I work in …": "I work in procurement at ZOOD" names a department first.
  const work = /^i\s+work\s+(?:at|for)\s+(.+)$/iu.exec(rest);
  if (work) {
    const value = tidy(work[1]!);
    return value && value.split(/\s+/).length <= 6 ? { target: 'employer', value, asked } : null;
  }
  const called = /^(?:i\s+am|i['’]m)\s+called\s+(.+)$/iu.exec(rest);
  if (called) {
    const value = tidy(called[1]!);
    return value && !/\d/.test(value) ? { target: nameTarget(value), value, asked } : null;
  }

  // Arabic: «رقم جوالي 05…», «اسمي محمد», «ايميلي هو …».
  const words = rest.split(/\s+/);
  let best: { target: Target | 'name'; count: number } | null = null;
  for (const [target, forms] of MINE_AR) {
    for (const form of forms) {
      const count = form.split(' ').length;
      if (count > (best?.count ?? 0) && count < words.length && labelKey(words.slice(0, count).join(' ')) === form) best = { target, count };
    }
  }
  if (!best) return null;
  const value = tidy(
    words
      .slice(best.count)
      .join(' ')
      .replace(/^(?:هو|هي|يكون)\s+/u, ''),
  );
  if (!value || looksLikeCard(value)) return null;
  if (best.target === 'name') return /\d/.test(value) || value.split(/\s+/).length > 6 ? null : { target: nameTarget(value), value, asked };
  if (!fitsTarget(best.target, value) || value.split(/\s+/).length > 8) return null;
  return { target: best.target, value, asked };
}

/** A detail said in the chat as a line of the card. */
export function lessonFromTalk(said: Said, profile: WalletProfile, label: string): Lesson | null {
  const holds = valueOf(profile, said.target);
  if (holds && same(holds, said.value)) return null;
  return { id: `said.${said.target}`, label, target: said.target, value: said.value, confident: true, replaces: holds, key: `@${said.target}` };
}

/**
 * The detail a short question asks back — "what is my IBAN?", «كم رقم
 * جوالي؟», «وش ايميلي» — answered from My details on the device, with no
 * model to misremember it. `null` when it asks anything else.
 */
export function askedDetail(text: string): Target | 'name' | null {
  const whole = text.trim();
  if (!whole || whole.length > 80 || whole.includes('\n')) return null;
  const english = /^(?:what\s+is|what['’]s|whats|tell\s+me|show\s+me|do\s+you\s+(?:know|remember)|remind\s+me\s+(?:of\s+)?)\s*my\s+(.{2,40}?)\s*[?.!]*$/iu.exec(whole);
  if (english) {
    const what = english[1]!.trim();
    if (isPrivate([what])) return null;
    if (/^(?:full\s+)?name$/i.test(what)) return 'name';
    return targetFor(what, {});
  }
  const arabic = /^(?:ما\s+هو|ما\s+هي|ماهو|ماهي|ما|كم|وش|ايش|إيش|شنو|هل\s+تعرف|تعرف|ذك[ّ]?رني\s+ب|اعطني|عطني)\s*(.{2,40}?)\s*[?؟.!]*$/u.exec(whole);
  if (!arabic) return null;
  const key = labelKey(arabic[1]!);
  for (const [target, forms] of MINE_AR) if (forms.includes(key)) return target;
  return null;
}

/** What My details holds for a question's detail, or '' (a name in the question's own language first). */
export function answerFor(asked: Target | 'name', profile: WalletProfile, arabic: boolean): string {
  if (asked !== 'name') return valueOf(profile, asked);
  const [first, second] = arabic ? (['nameAr', 'nameEn'] as const) : (['nameEn', 'nameAr'] as const);
  return valueOf(profile, first) || valueOf(profile, second);
}

/* ----------------------------------------------------- for the device's model */

/** Details that never go into a model's context, on the device or off it: they stay where the Wallet keeps them. */
const KEPT_FROM_MODELS: readonly Target[] = ['nationalId', 'passportNo', 'passportExpiry', 'birthDate', 'bank.iban', 'bank.holder', 'bank.bank'];

/**
 * Who the person is, for a model that runs on this device: the plain details
 * of the first profile — name, work, city, how to reach them — one per line.
 * IDs, passports and bank details are never part of it.
 */
export function aboutMe(profile: WalletProfile): string {
  const lines: string[] = [];
  const say = (label: string, target: Target) => {
    const value = KEPT_FROM_MODELS.includes(target) ? '' : valueOf(profile, target);
    if (value) lines.push(`- ${label}: ${value.replace(/[<>\n]/g, ' ').slice(0, 120)}`);
  };
  say('Name (Arabic)', 'nameAr');
  say('Name (English)', 'nameEn');
  say('Nationality', 'nationality');
  say('Employer', 'employer');
  say('Job title', 'jobTitle');
  say('City', 'address.city');
  say('Mobile', 'phone');
  say('E-mail', 'email');
  return lines.join('\n');
}

export const keptFromModels = (target: Target): boolean => KEPT_FROM_MODELS.includes(target);
