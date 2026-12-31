/**
 * A spoken answer as its field is written, and as it is said back: "zero
 * five zero one…" goes into the box as 0501… and is read back digit by
 * digit; a date goes in the way the form writes dates and is read back with
 * its month's name, so that the 7th of March is never taken for the 3rd of
 * July. Null when the words are not what the field takes.
 */
import type { Lang } from '../../i18n/messages';
import type { Box } from '../profile/fit';
import { dateAs, fitted, tooLong } from '../profile/fit';
import { amountSaid, codeSaid, daySaid, digitsSaid, emailSaid, isoOf, wholeIban, withoutLead } from './answers';

/** What a text field takes. */
export type Takes = 'text' | 'email' | 'phone' | 'digits' | 'code' | 'iban' | 'amount' | 'date' | 'hijri';
export type TextBox = Box;

/** The way dates are written here, where the form does not say. */
const DAY_FIRST = 'dd/mm/yyyy';

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A date kept as `1990-03-07`, as the box takes it. */
export function writtenDate(iso: string, box: TextBox): string {
  if (!ISO.test(iso)) return iso;
  const written = dateAs(iso, box.datePattern ?? DAY_FIRST);
  // One box for each digit: no room for the signs between them.
  return tooLong(written, box) && box.maxLength === 8 && !box.datePattern ? dateAs(iso, 'ddmmyyyy') : written;
}

/** The answer read as `takes`: what is written, and the date it stands for. */
export function answerFor(words: string, takes: Takes, box: TextBox, today: Date): { value: string; iso?: string } | null {
  switch (takes) {
    case 'email': {
      const value = emailSaid(words);
      return value ? { value } : null;
    }
    case 'phone':
    case 'digits': {
      const value = digitsSaid(withoutLead(words)) ?? (takes === 'digits' ? codeSaid(withoutLead(words)) : null);
      return value ? { value: fitted(value, box) } : null;
    }
    case 'code':
    case 'iban': {
      const value = codeSaid(withoutLead(words));
      if (value && takes === 'iban' && !wholeIban(value)) return null;
      return value ? { value: fitted(value, box) } : null;
    }
    case 'amount': {
      const value = amountSaid(withoutLead(words));
      return value ? { value } : null;
    }
    case 'date':
    case 'hijri': {
      const day = daySaid(words, today, takes === 'hijri');
      if (!day) return null;
      const iso = isoOf(day);
      return { value: writtenDate(iso, box), iso };
    }
    case 'text': {
      const value = withoutLead(words);
      return value ? { value } : null;
    }
  }
}

const DIGITS: Record<Lang, readonly string[]> = {
  en: ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'],
  ar: ['صفر', 'واحد', 'اثنين', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'],
};

const eachDigit = (value: string, lang: Lang): string =>
  [...value]
    .map((sign) => (/\d/.test(sign) ? DIGITS[lang][Number(sign)]! : sign === '+' ? (lang === 'ar' ? 'زائد' : 'plus') : /[A-Za-z]/.test(sign) ? sign.toUpperCase() : ''))
    .filter(Boolean)
    // A breath every few digits, as a person says a number.
    .map((word, at, all) => (at % 3 === 2 && at < all.length - 1 ? `${word},` : word))
    .join(' ');

/** A date in words: "7 March 1990", «7 مارس 1990». */
export function dayInWords(iso: string, lang: Lang, hijri: boolean): string {
  const [, year, month, day] = ISO.exec(iso) ?? [];
  if (!year) return iso;
  if (hijri) return `${Number(day)} / ${Number(month)} / ${year}`;
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
}

/** The value as it is said. An ID, an IBAN and the like of My details only by its last four signs: someone may be in the room. */
export function saidAs(value: string, takes: Takes, lang: Lang, iso?: string): string {
  switch (takes) {
    case 'phone':
    case 'digits':
    case 'code':
    case 'iban':
      return eachDigit(value, lang);
    case 'email':
      return value.replace(/@/g, ' at ').replace(/\./g, ' dot ').replace(/_/g, ' underscore ').replace(/-/g, ' dash ').replace(/\s+/g, ' ').trim();
    case 'date':
    case 'hijri':
      return iso ? dayInWords(iso, lang, takes === 'hijri') : value;
    default:
      return value;
  }
}
