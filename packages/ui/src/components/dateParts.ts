/** A date being chosen in three parts, each empty until it is. */
export interface DateParts {
  day: string;
  month: string;
  year: string;
}

export function partsOf(value: string): DateParts {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return found ? { year: found[1]!, month: found[2]!, day: found[3]! } : { day: '', month: '', year: '' };
}

/** How many days the month has; the most it can while the year is not chosen. */
export function daysIn(month: string, year: string): number {
  if (!month) return 31;
  return new Date(Date.UTC(year ? Number(year) : 2000, Number(month), 0)).getUTCDate();
}

/** `2026-02-28`, or nothing until all three are chosen; a day the month does not have is its last. */
export function dateOf({ day, month, year }: DateParts): string {
  if (!day || !month || !year) return '';
  return `${year}-${month}-${String(Math.min(Number(day), daysIn(month, year))).padStart(2, '0')}`;
}
