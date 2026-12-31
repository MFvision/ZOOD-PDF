import type { Lang, TKey, TParams } from '../i18n/messages';
import type { PageWork } from './pageWork';
import type { QuickTool, QuickToolId } from './plan';

type T = (key: TKey, params?: TParams) => string;

/**
 * A number with its noun: "3 pages", "صفحتين". Arabic has a form for one,
 * for two, for three to ten and for eleven to ninety-nine; one form with a
 * number in front of it reads as a mistake for most of them. The Arabic is
 * in the case that follows «إلى» or «استخراج», so it belongs inside such a
 * sentence and not on its own.
 */
export function counted(t: T, lang: Lang, noun: 'pages' | 'files', count: number): string {
  const rule = new Intl.PluralRules(lang).select(count);
  return t(`quick.count.${noun}.${rule === 'zero' ? 'other' : rule}`, { count });
}

/** What a tool does to the pages it is given, for its button. */
const DOES: Partial<Record<QuickToolId, TKey>> = { extract: 'quick.do.extract', resize: 'quick.do.resize', watermark: 'quick.do.mark' };

/** What the main button says will happen. With nothing chosen it is off, and only names the job. */
export function doWords(tool: QuickTool, work: PageWork | null, files: number, t: T, lang: Lang): string {
  const several = files > 1;
  if (!work) return t('quick.run', { files: counted(t, lang, 'files', files) });
  if (!work.ready) return t(tool.labelKey);
  if (tool.id === 'split') return several ? t('quick.do.splitEach') : t('quick.do.split', { files: counted(t, lang, 'files', work.made) });
  // With several files the number is said only when it is the same in each.
  const pages = several && !work.same ? t('quick.count.pages.chosen') : counted(t, lang, 'pages', work.taken);
  const does = DOES[tool.id];
  if (!does) return t(tool.labelKey);
  // Extract takes the pages out of each file; the others change them where they are.
  if (several && tool.id === 'extract') return t('quick.do.extractEach', { pages });
  const what = t(does, { pages });
  return several ? t('quick.do.each', { what }) : what;
}

/** What the choice comes to so far, or how to make one. */
export function choiceWords(picks: 'pages' | 'cuts', work: PageWork, count: number, t: T, lang: Lang): string {
  if (picks === 'cuts') {
    if (count < 2) return t('quick.cut.onePage');
    if (work.made === 0 || (work.chosen.size === 0 && work.taken === count)) return t('quick.cut.hint');
    return t('quick.cut.count', { pages: counted(t, lang, 'pages', work.taken), files: counted(t, lang, 'files', work.made) });
  }
  return work.ready ? t('quick.pick.count', { count: work.taken, total: count }) : t('quick.pick.hint');
}
