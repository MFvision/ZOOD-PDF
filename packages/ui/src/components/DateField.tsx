import { useId, useState } from 'react';
import { useI18n } from '../i18n/useT';
import { dateOf, daysIn, partsOf } from './dateParts';
import type { DateParts } from './dateParts';

/** The first year offered; files are younger than PDF. */
const FIRST_YEAR = 1990;
const two = (n: number) => String(n).padStart(2, '0');

/**
 * A date: its day, month and year, each picked from a list in the app's
 * language. The browser's own date box shows "mm/dd/yyyy" and its calendar
 * in the browser's language, whatever the page says (2026-12-31).
 */
export function DateField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const { t, lang } = useI18n();
  const id = useId();
  const [draft, setDraft] = useState<DateParts>(() => partsOf(value));
  // Set from outside ("clear filters"): what is shown is the value again.
  const parts = value !== dateOf(draft) ? partsOf(value) : draft;
  const set = (change: Partial<DateParts>) => {
    const next = { ...parts, ...change };
    const day = next.day && Number(next.day) > daysIn(next.month, next.year) ? two(daysIn(next.month, next.year)) : next.day;
    setDraft({ ...next, day });
    const date = dateOf({ ...next, day });
    if (date !== value) onChange(date);
  };
  const month = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB', { month: 'long', timeZone: 'UTC' });
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: thisYear - FIRST_YEAR + 1 }, (_, i) => String(thisYear - i));
  if (parts.year && !years.includes(parts.year)) years.push(parts.year);
  return (
    <div className="field date-field" role="group" aria-labelledby={id}>
      <span id={id}>{label}</span>
      <div className="date-field-parts">
        <select className="select" aria-label={t('date.day')} value={parts.day} onChange={(event) => set({ day: event.target.value })}>
          <option value="">{t('date.day')}</option>
          {Array.from({ length: daysIn(parts.month, parts.year) }, (_, i) => (
            <option key={i} value={two(i + 1)}>
              {i + 1}
            </option>
          ))}
        </select>
        <select className="select" aria-label={t('date.month')} value={parts.month} onChange={(event) => set({ month: event.target.value })}>
          <option value="">{t('date.month')}</option>
          {Array.from({ length: 12 }, (_, i) => (
            <option key={i} value={two(i + 1)}>
              {month.format(new Date(Date.UTC(2024, i, 1)))}
            </option>
          ))}
        </select>
        <select className="select" aria-label={t('date.year')} value={parts.year} onChange={(event) => set({ year: event.target.value })}>
          <option value="">{t('date.year')}</option>
          {years.map((year) => (
            <option key={year} value={year}>
              {year}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
