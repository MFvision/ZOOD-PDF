import { describe, expect, it } from 'vitest';
import { translate } from '../i18n/messages';
import { asksFirst } from './book';
import { risky } from './guide';
import { asksToSee, leftToThePerson, takesAway } from './losing';
import { SETTINGS_BOOK, applySetting, settingAsked } from './settingsBook';
import type { SettingSetters } from './settingsBook';

/*
 * The rule of 2026-12-31: whatever resets, deletes or clears in ZOOD, asked for
 * by chat or by voice, first says exactly what it will do and waits for a yes.
 */
const setting = (id: string, value: string | null) => ({ id: 'setting', setting: id, value, label: id });
const nothing: SettingSetters = { setLang: () => undefined, setTheme: () => undefined, setLook: () => undefined, theme: 'light', look: 'zood', lang: 'en' };

describe('what takes something away', () => {
  it('is said before a setting that keeps less is changed, and not before one that keeps as much or more', () => {
    const now = { versions: 20, recentLimit: 20, undoSteps: 100 };
    for (const [id, value] of [['versions', '5'], ['recentLimit', '10'], ['undoSteps', '50']] as const) {
      const away = takesAway(setting(id, value), now);
      expect(away, id).not.toBeNull();
      for (const lang of ['en', 'ar'] as const) expect(translate(lang, away!.key, away!.vars), `${id} ${lang}`).toContain(value);
    }
    expect(takesAway(setting('versions', '0'), now)).not.toBeNull();
    for (const [id, value] of [['versions', '20'], ['recentLimit', '20'], ['recentLimit', '50'], ['undoSteps', '200'], ['undoSteps', '100'], ['theme', 'dark'], ['versions', null]] as const)
      expect(takesAway(setting(id, value), now), `${id}=${value}`).toBeNull();
  });

  it('is said before a form is made final, and that step asks first', () => {
    const flatten = { id: 'flatten', label: translate('en', 'forms.flatten') };
    expect(takesAway(flatten, { versions: 5, recentLimit: 20, undoSteps: 100 })).not.toBeNull();
    for (const lang of ['en', 'ar'] as const) expect(asksFirst({ id: 'flatten', label: translate(lang, 'forms.flatten') }), lang).toBe(true);
  });

  // Every setting, the next one too: one named for taking away is never done from here.
  it('is left to the person for every setting whose name resets, deletes or clears', async () => {
    const named = SETTINGS_BOOK.filter((entry) =>
      /\b(?:reset|clear|delete|remove|forget|erase|empty|restore|wipe)|مسح|حذف|إزالة|تفريغ|استعادة|إعادة/i.test(`${translate('en', entry.label)} ${translate('ar', entry.label)}`),
    );
    expect(named.map((entry) => entry.id).sort()).toEqual(['clearRecent', 'forgetChats', 'resetAll']);
    for (const entry of named) {
      expect(entry.kind, entry.id).toBe('show');
      expect(risky(translate('en', entry.label)) && risky(translate('ar', entry.label)), `${entry.id}: a click on it would not ask`).toBe(true);
      expect(leftToThePerson(entry.id), `${entry.id}: what it does is not said`).not.toBeNull();
      for (const value of ['on', 'off', 'yes']) expect(await applySetting(entry, value, nothing), `${entry.id}=${value}`).toBe(false);
      for (const name of entry.names) expect(settingAsked(name, true)?.value ?? null, name).toBeNull();
    }
  });

  it('knows all the settings put back as they were, however it is said', () => {
    for (const words of ['put all settings back', 'start over with the settings', 'put the settings back as they were', 'restore the default settings', 'change all my settings to the original', 'رجع الإعدادات زي أول', 'صفّر الإعدادات', 'رجّع كل الإعدادات الأصلية'])
      expect([words, settingAsked(words, true)?.entry.id]).toEqual([words, 'resetAll']);
    for (const words of ['take me back to the settings', 'open the settings', 'change the ring settings', 'افتح الإعدادات'])
      expect([words, settingAsked(words, true)?.entry.id === 'resetAll']).toEqual([words, false]);
  });
});

describe('a setting asked to be shown, and one asked to be changed', () => {
  it('knows them apart, since only the first is done once it is shown', () => {
    for (const words of ['show me the undo steps setting', 'open the theme setting', 'please open language', 'where is dark mode', 'وين إعداد اللغة', 'افتح إعداد المظهر']) expect([words, asksToSee(words)]).toEqual([words, true]);
    for (const words of ['fewer undo steps', 'change the menu', 'make the icons another size', 'غيّر حجم الأيقونات', 'خطوات تراجع أقل']) expect([words, asksToSee(words)]).toEqual([words, false]);
  });
});
