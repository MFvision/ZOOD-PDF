import { fitsTarget, isEmail, isPrivate, isSaudiIban, isSaudiMobile, latinDigits, looksLikeCard } from './learn';
import type { Lesson } from './learn';
import { LIMITS, readLabel, targetFor, valueOf } from './wallet';
import type { Target, WalletProfile } from './wallet';

/**
 * "Find my details in my documents": the person's details as documents they
 * picked spell them out — a labelled value («رقم الجوال: 05…», "IBAN: SA…")
 * or a value whose shape says what it is (an e-mail, a Saudi mobile number,
 * a Saudi IBAN). Fixed patterns only, on this device: nothing is guessed,
 * no model is asked, and what is found is only offered on the card, with the
 * file it came from, for the person to tick.
 */

/** How much of a document is read: its details are on its first pages. */
export const SCAN_LIMITS = { files: 12, pages: 12, lines: 3000, line: 400 } as const;

export interface FoundDetail {
  target: Target;
  value: string;
  /** A label beside it said what it is; otherwise only its shape did. */
  labelled: boolean;
  /** How many times it was seen. */
  count: number;
  /** The file it was first seen in. */
  file: string;
}

const SEPARATOR = /\s*[:：]\s*|\t+|\s{3,}|\s+[-–—]\s+/u;
const hasArabic = (text: string) => /[؀-ۿ]/.test(text);
const hasLatin = (text: string) => /[A-Za-z]/.test(text);

/** Details whose value is free text: taken only when short, so a paragraph is never a "city". */
const FREE: readonly Target[] = ['nameAr', 'nameEn', 'nationality', 'employer', 'jobTitle', 'address.street', 'address.district', 'address.city', 'address.text', 'bank.bank', 'bank.holder'];

function tidy(target: Target, value: string): string {
  const text = value.replace(/\s+/g, ' ').replace(/^[\s:：.-]+|[\s.،,;؛]+$/gu, '').trim();
  if (target === 'bank.iban') return latinDigits(text).replace(/\s/g, '').toUpperCase();
  return text.slice(0, LIMITS.value);
}

function labelled(label: string, value: string): { target: Target; value: string } | null {
  const what = label.trim();
  if (!what || what.length > 40 || isPrivate([what])) return null;
  let target = targetFor(what, {});
  if (!target) return null;
  if (target === 'nameAr' && hasLatin(value) && !hasArabic(value)) target = 'nameEn';
  else if (target === 'nameEn' && hasArabic(value) && !hasLatin(value)) target = 'nameAr';
  const clean = tidy(target, value);
  if (!clean || looksLikeCard(clean) || !fitsTarget(target, clean)) return null;
  if (FREE.includes(target) && (clean.length > 60 || clean.split(' ').length > 8 || /\d{5,}/.test(clean))) return null;
  // A value that is itself a label ("Name:  Mobile:") is the next column's heading, not this one's value.
  if (readLabel(clean, {}) !== null) return null;
  return { target, value: clean };
}

const EMAIL = /[^\s@<>()[\]:;,"']{1,64}@[^\s@<>()[\]:;,"']+\.[A-Za-z]{2,}/g;
const MOBILE = /(?<![\d+])(?:\+966|00966|966|0)[\s-]?5\d(?:[\s-]?\d){7}(?!\d)/g;
const IBAN = /(?<![A-Z0-9])SA\d{2}(?:\s?[A-Z0-9]){20}(?![A-Z0-9])/g;

/** The details the lines of one document spell out. Every loop is bounded by `SCAN_LIMITS`. */
export function detailsInText(lines: readonly string[], file: string, into: Map<string, FoundDetail> = new Map()): Map<string, FoundDetail> {
  const add = (target: Target, value: string, isLabelled: boolean) => {
    const key = `${target}|${latinDigits(value).replace(/[\s-]/g, '').toLowerCase()}`;
    const seen = into.get(key);
    if (seen) into.set(key, { ...seen, count: seen.count + 1, labelled: seen.labelled || isLabelled });
    else if (into.size < 400) into.set(key, { target, value, labelled: isLabelled, count: 1, file });
  };
  const text = lines.slice(0, SCAN_LIMITS.lines).map((line) => line.slice(0, SCAN_LIMITS.line).trim());
  for (let i = 0; i < text.length; i += 1) {
    const line = text[i]!;
    if (!line) continue;
    // A labelled value: "Label: value", or the label on a line of its own and the value under it.
    const cut = SEPARATOR.exec(line);
    const label = cut ? line.slice(0, cut.index) : line.replace(/[:：]\s*$/u, '');
    const rest = cut ? line.slice(cut.index + cut[0].length).trim() : '';
    const below = text[i + 1] ?? '';
    const found = rest ? labelled(label, rest) : below ? labelled(label, below) : null;
    if (found) add(found.target, found.value, true);

    // A value its shape gives away, with no label needed.
    const plain = latinDigits(line);
    for (const match of plain.match(EMAIL) ?? []) if (isEmail(match)) add('email', match.replace(/[.]+$/, ''), false);
    for (const match of plain.match(MOBILE) ?? []) if (isSaudiMobile(match)) add('phone', match.replace(/[\s-]/g, ''), false);
    for (const match of plain.toUpperCase().match(IBAN) ?? []) if (isSaudiIban(match)) add('bank.iban', match.replace(/\s/g, ''), false);
  }
  return into;
}

/**
 * What was found, as lines of the card: for each detail the value a label
 * named most often (else the one seen most), left out when My details holds
 * it already. Only a labelled one is ticked: a number on a page may be
 * anyone's.
 */
export function lessonsFromDocuments(found: ReadonlyMap<string, FoundDetail>, profile: WalletProfile, labelOf: (target: Target) => string): (Lesson & { file: string })[] {
  const best = new Map<Target, FoundDetail>();
  for (const one of found.values()) {
    const now = best.get(one.target);
    const better = !now || (one.labelled && !now.labelled) || (one.labelled === now.labelled && one.count > now.count);
    if (better) best.set(one.target, one);
  }
  const out: (Lesson & { file: string })[] = [];
  for (const one of best.values()) {
    const holds = valueOf(profile, one.target);
    if (holds && latinDigits(holds).replace(/[\s-]/g, '').toLowerCase() === latinDigits(one.value).replace(/[\s-]/g, '').toLowerCase()) continue;
    out.push({ id: `doc.${one.target}`, label: labelOf(one.target), target: one.target, value: one.value, confident: one.labelled && holds === '', replaces: holds, key: `@${one.target}`, file: one.file });
  }
  return out;
}
