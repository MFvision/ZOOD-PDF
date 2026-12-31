/**
 * A saved detail as one box of a form takes it. A box may take only so many
 * characters, and what is longer is cut by the view without a word: "+966 50
 * 123 4567" was saved as "+966 50 12" (2026-12-31). And a date box has its
 * own way of writing a date: 1990-03-07 went into a dd/mm/yyyy box as it is
 * kept, not as it is asked for.
 */
export interface Box {
  /** The most characters it takes, when it says (`/MaxLen`). */
  maxLength?: number | null;
  /** How its form writes a date in it (`dd/mm/yyyy`), when it is a date box. */
  datePattern?: string | null;
  /** It takes a Hijri date: a Gregorian one is not put in it. */
  hijri?: boolean;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** A pattern of days, months and years only: a time or a weekday is not ours to write. */
const DATE_ONLY = /^(?:y{4}|yy|m{1,4}|d{1,2}|[^a-zA-Z])+$/;
const PARTS = /y{4}|yy|m{1,4}|d{1,2}/g;

/** A kept date (`1990-03-07`) written as `pattern` asks; anything else as it is. */
export function dateAs(value: string, pattern: string): string {
  const [, year, month, day] = ISO.exec(value.trim()) ?? [];
  if (!year || !month || !day || !DATE_ONLY.test(pattern)) return value;
  const name = MONTHS[Number(month) - 1];
  if (!name) return value;
  return pattern.replace(PARTS, (part) => {
    switch (part) {
      case 'yyyy':
        return year;
      case 'yy':
        return year.slice(2);
      case 'mmmm':
        return name;
      case 'mmm':
        return name.slice(0, 3);
      case 'mm':
        return month;
      case 'm':
        return String(Number(month));
      case 'dd':
        return day;
      default:
        return String(Number(day));
    }
  });
}

/** The other way: a date read from a box of `pattern`, as details keep it; anything else as it is. */
export function dateFrom(value: string, pattern: string): string {
  if (!DATE_ONLY.test(pattern) || /mmm|(^|[^y])yy($|[^y])/.test(pattern)) return value;
  const order: string[] = [];
  const shape = pattern
    .replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
    .replace(PARTS, (part) => {
      order.push(part[0]!);
      return part === 'yyyy' ? '(\\d{4})' : '(\\d{1,2})';
    });
  const found = new RegExp(`^${shape}$`).exec(value.trim());
  if (!found || [...order].sort().join('') !== 'dmy') return value;
  const at = (part: string) => found[order.indexOf(part) + 1]!.padStart(2, '0');
  const iso = `${at('y')}-${at('m')}-${at('d')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : value;
}

const length = (text: string) => [...text].length;

/** Whether `value` is longer than the box takes: typed in, it would be cut. */
export const tooLong = (value: string, box: Box | undefined): boolean => Boolean(box?.maxLength && length(value) > box.maxLength);

/**
 * `value` as the box takes it: a date in its pattern; a number too long for
 * it without its spaces and dashes, and a Saudi one from there without its
 * country code, which is the same number. Never cut: what is still too long
 * comes back whole, for the person to be told (`tooLong`).
 */
export function fitted(value: string, box: Box | undefined): string {
  const text = box?.datePattern ? dateAs(value, box.datePattern) : value;
  if (!box?.maxLength || !tooLong(text, box) || ISO.test(text)) return text;
  // A phone, an ID or an IBAN: grouped only to be read.
  if (!/^(?:\+|[A-Z]{2}\d{2})?[\d\s().-]+$/i.test(text) || text.replace(/\D/g, '').length < 7 || /^\d{1,2}[-.]\d{1,2}[-.]\d{4}$/.test(text)) return text;
  const bare = text.replace(/[\s().-]/g, '');
  const local = bare.replace(/^(?:\+|00)966(?=\d{8,9}$)/, '0');
  return [bare, local].find((one) => !tooLong(one, box)) ?? text;
}
