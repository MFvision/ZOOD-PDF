import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOOK_WORDS, TOOL_WORDS, intentOf, partsOf, stepOf } from './book';
import type { BookEntry } from './book';
import { FRESH, OWN_WAY, PHRASES, SOMETHING_ELSE } from './coverage.cases';
import { asksAboutWords, asksForText, asksTheWorld } from './content';
import { aCommandMayDoIt, asksOfAnother, asksOfThePage, asksSomethingElse, saidInPassing } from './elsewhere';
import { asksOfAPart } from './parts';
import { fuzzyOffers, fuzzyPick } from './fuzzy';
import { withoutReason } from './reason';
import { refusal, settingRefused } from './negation';
import { SETTINGS_BOOK, settingAsked, settingFirst, settingsPageAsked } from './settingsBook';
import { translate } from '../i18n/messages';
import type { TKey } from '../i18n/messages';
import { TOOLS } from '../tools/tools';

/**
 * Ask ZOOD's reach, measured: every request of `coverage.cases.ts` is run
 * through the lanes the island runs before any model (`Island.tsx`
 * `respond`): settings named with a choice, the command book, settings by
 * name, then by their words one by one. And every setting in Settings and
 * every menu command must be known to them by name, so a new one cannot be
 * added that Ask ZOOD does not know ("change the menu" once found nothing).
 */

const MENU: ReadonlyArray<readonly [string, TKey, TKey]> = [
  ['about', 'help.about', 'app.name'], ['settings', 'settings.open', 'app.name'],
  ['open', 'file.open', 'menu.file'], ['save', 'file.save', 'menu.file'], ['versions', 'versions.menu', 'menu.file'],
  ['save-device', 'cloud.menu.saveToDevice', 'menu.file'], ['print', 'file.print', 'menu.file'], ['close', 'file.close', 'menu.file'],
  ['undo', 'edit.undo', 'menu.edit'], ['redo', 'edit.redo', 'menu.edit'], ['edit-mode', 'edit.mode', 'menu.edit'],
  ['find', 'edit.find', 'menu.edit'], ['goto', 'edit.goToPage', 'menu.edit'], ['flatten', 'forms.flatten', 'menu.edit'],
  ['zoom-in', 'view.zoomIn', 'menu.view'], ['zoom-out', 'view.zoomOut', 'menu.view'], ['fit-width', 'view.fitWidth', 'menu.view'],
  ['fit-page', 'view.fitPage', 'menu.view'], ['actual', 'view.actualSize', 'menu.view'], ['left-pane', 'view.leftPane', 'menu.view'],
  ['pane-bookmarks', 'view.bookmarks', 'menu.view'], ['pane-attachments', 'view.attachments', 'menu.view'], ['pane-layers', 'view.layers', 'menu.view'],
  ['right-pane', 'view.rightPane', 'menu.view'], ['markup', 'shell.markup', 'menu.view'], ['read-aloud', 'readAloud.label', 'menu.view'],
  ['present', 'present.start', 'menu.tools'], ['phone-remote', 'remote.menu', 'menu.tools'],
  ['support', 'help.support', 'menu.help'], ['report', 'help.report', 'menu.help'], ['ideas', 'help.ideas', 'menu.help'],
  ['tour', 'help.tour', 'menu.help'], ['whats-new', 'help.whatsNew', 'menu.help'], ['ask-keys', 'help.askKeys', 'menu.help'], ['ask-guide', 'help.askGuide', 'menu.help'],
  ['quick-asks', 'help.quickAsks', 'menu.help'], ['always-ready', 'help.reach', 'menu.help'], ['ai-chat', 'help.aiChat', 'menu.help'],
  ['shortcuts', 'help.shortcuts', 'menu.help'],
];

function entries(lang: 'ar' | 'en'): BookEntry[] {
  const list: BookEntry[] = MENU.map(([id, key, menu]) => ({ id, label: translate(lang, key), menu: translate(lang, menu), enabled: true }));
  for (const tool of TOOLS) list.push({ id: `tool-${tool.id}`, label: translate(lang, tool.labelKey), menu: translate(lang, 'menu.tools'), enabled: true });
  for (const layout of ['continuous', 'single', 'two', 'book'] as const)
    list.push({ id: `layout-${layout}`, label: `${translate(lang, 'prefs.pageLayout')}: ${translate(lang, `prefs.layout.${layout}`)}`, menu: translate(lang, 'menu.view'), enabled: true });
  list.push({ id: 'home', label: translate(lang, 'home.title'), menu: '', enabled: true });
  return list;
}

const QUESTION = /[?؟]|^(?:what|why|which|who|is|are|does|ما |ماذا|وش |ايش|ليش|لماذا|هل )/i;

/** Where the island's lanes take `words`, as the cases write it; `offer: …` for a choice offered. */
function route(words: string, list: BookEntry[]): string {
  // A "don't" first (`negation.ts`): nothing, a setting turned off, or the model's to read whole.
  const refused = refusal(words);
  if (refused === 'all') {
    const off = settingRefused(withoutReason(words), true);
    return off ? `setting:${off.entry.id}=${off.value ?? ''}` : 'NOTHING';
  }
  if (refused === 'some') return 'MODEL';
  const said = intentOf(words);
  const question = !said && QUESTION.test(words.trim());
  // Something no setting does (`elsewhere.ts`): only a command named outright is tried before the models.
  const ofThePage = asksOfThePage(words);
  // Of all that was said, as the island asks it: without the reason "the picture black" was gone.
  const mayDoIt = aCommandMayDoIt(words);
  const about = asksAboutWords(words) || asksForText(words) || asksSomethingElse(words) || saidInPassing(words) || asksOfAnother(words);
  if (!question && (about || ofThePage || !settingFirst(withoutReason(words)))) {
    const parts = partsOf(words);
    const steps = parts.map((part) => stepOf(part, list));
    if (parts.length && steps.every(Boolean))
      return 'book:' + steps.map((step) => `${step!.id}${step!.page ? `#${step!.page}` : ''}${step!.query ? `?${step!.query}` : ''}`).join('+');
  }
  if (about) return 'MODEL';
  words = withoutReason(words);
  if (!ofThePage && (said || !/[?؟]/.test(words))) {
    const asked = settingAsked(words, true);
    if (asked) return `setting:${asked.entry.id}=${asked.value ?? ''}`;
    const page = settingsPageAsked(words);
    if (page !== undefined) return `page:${page ?? 'general'}`;
  }
  if (!question && !asksTheWorld(words) && (!ofThePage || mayDoIt)) {
    const picked = fuzzyPick(words, list, true, !ofThePage);
    if (picked) return picked.kind === 'book' ? `book:${picked.step.id}` : `setting:${picked.ask.entry.id}=${picked.ask.value ?? ''}`;
    const offers = fuzzyOffers(words, list, true, !ofThePage).map((one) => (one.kind === 'book' ? `book:${one.step.id}` : `setting:${one.ask.entry.id}=${one.ask.value ?? ''}`));
    if (offers.length) return `offer: ${offers.join(' , ')}`;
  }
  return 'MODEL';
}

function measure(cases: ReadonlyArray<readonly [string, string]>) {
  const rows = { reached: 0, offered: 0, missed: [] as string[], wrong: [] as string[], total: 0 };
  for (const lang of ['en', 'ar'] as const) {
    const list = entries(lang);
    for (const [words, expected] of cases) {
      rows.total += 1;
      const got = route(words, list);
      const answers = expected.split('|');
      if (answers.some((one) => (one === 'MODEL' ? got === 'MODEL' || got.startsWith('offer') : got.startsWith(one)))) rows.reached += 1;
      else if (got.startsWith('offer') && answers.some((one) => got.includes(one))) rows.offered += 1;
      else if (got === 'MODEL' || got.startsWith('offer')) rows.missed.push(`${lang} ${words} → ${got}`);
      else rows.wrong.push(`${lang} ${words} → ${got} (want ${expected})`);
    }
  }
  return rows;
}

describe('Ask ZOOD reach', () => {
  it('reaches nearly every request it was written with', () => {
    const rows = measure(PHRASES);
    expect(rows.reached / rows.total).toBeGreaterThanOrEqual(0.97);
  }, 30_000);

  it('reaches or offers most fresh requests, and does nothing it was not asked', () => {
    const rows = measure(FRESH);
    expect(rows.reached / rows.total).toBeGreaterThanOrEqual(0.7);
    expect((rows.reached + rows.offered) / rows.total).toBeGreaterThanOrEqual(0.88);
    // A wrong pick of a setting's row only shows it; a wrong command would do something.
    expect(rows.wrong.filter((row) => row.includes('→ book:')), rows.wrong.join('\n')).toEqual([]);
  }, 30_000);

  it('reaches a setting asked for in a person\'s own way, with a slip or a please', () => {
    const missed = OWN_WAY.map(([words, id]) => [words, id, route(words, entries('en'))] as const).filter(([, id, got]) => !new RegExp(id).test(got));
    expect(missed.map(String)).toEqual([]);
  }, 30_000);

  // "Instead of" between two people's things chooses nothing of ZOOD's (the computer extra judge, 2027-01-02, after K65).
  it.each(["put my name instead of Sara's", 'use my work address instead of my home address', 'write my email instead of the company email', 'use my signature instead of the stamp', 'اكتب اسمي بدل اسم سارة', 'حط عنوان العمل بدل عنوان البيت', 'حط جوالي بدل جوال المدير'])(
    '"%s" shows no setting',
    (words) => expect(route(words, entries('en'))).not.toMatch(/setting:|page:/),
  );

  it('runs no command that is named only as what is not wanted', () => {
    expect(route('show me the shortcuts instead of the tour', entries('en'))).not.toContain('book:tour');
    expect(route('undo instead of redo', entries('en'))).toBe('book:undo');
  });

  // A place is on the page only when it is none of ZOOD's own (the computer extra judge, 2027-01-02).
  it('takes the text on its own buttons, screen or window for its own', () => {
    const own = ['make the text on the buttons bigger', 'make the text on my screen bigger', 'make the text in the interface bigger', 'make the text on the screen smaller', 'make the text in the window bigger', 'make the writing on the icons bigger', 'make the text in your answers bigger', 'خل الكتابة في الأزرار أكبر', 'كبر الكلام اللي في الشاشة', 'خل الكلام في الواجهة أكبر'];
    expect(own.filter(asksOfAPart)).toEqual([]);
    expect(route('make the text on the buttons bigger', entries('en'))).toBe('setting:iconSize=large');
    expect(route('خل الكتابة على الأزرار أكبر', entries('ar'))).toBe('setting:iconSize=large');
    // «الكلام» that is to be bigger is written, not spoken.
    for (const words of ['خل الكلام في الواجهة أكبر', 'خل الكلام اللي على الشاشة أكبر', 'كبر الكلام اللي في الشاشة', 'خل الكلام اللي في التطبيق أصغر']) expect(route(words, entries('ar')), words).not.toContain('talkBack');
    expect(route('وقف الكلام', entries('ar'))).toBe('setting:talkBack=never');
  }, 30_000);

  // The menu's name is the name of one of its choices too, and the letters in it have no setting (2027-01-02).
  it('changes no layout of the menus for their letters, size or colour', () => {
    const asked = ['make the text in the menus bigger', 'make the words in the menus bigger', 'make the menu text larger', 'the menu writing is too small, make it bigger', 'make the menus blue', 'make the text in the menus red', 'خل الكلام في القوائم أكبر', 'خل خط القوائم أكبر'];
    const got = asked.flatMap((words) => [entries('en'), []].map((list) => `${words}: ${route(words, list)}`));
    expect(got.filter((row) => row.includes('setting:menuBar'))).toEqual([]);
  }, 30_000);

  it('takes none of its own settings for another program\'s', () => {
    const own = [...SETTINGS_BOOK.flatMap((entry) => [...entry.names, translate('en', entry.label), translate('ar', entry.label)]), ...[...PHRASES, ...FRESH].filter(([, wanted]) => /^(?:setting|page)/.test(wanted)).map(([words]) => words)];
    expect(own.filter((words) => asksOfAnother(words))).toEqual([]);
    for (const words of ['turn on dark mode in ZOOD', 'open files in windows', 'the keyboard shortcuts', 'use my phone as a remote', 'convert this to Excel', 'حوله وورد', 'اختصارات لوحة المفاتيح', 'من وين أغير اللغة', 'من اليوم خل الوضع داكن', 'open excel files in new tabs']) expect([words, asksOfAnother(words)]).toEqual([words, false]);
  }, 30_000);

  // "Send this file to Ahmed by email" was offered "Clear recent files", and "put the files back as they
  // were" reset every setting (2026-12-31): one word in common was taken for the whole request.
  it.each(SOMETHING_ELSE)('"%s" is not taken for a setting, nor offered as one', (words) => {
    for (const lang of ['en', 'ar'] as const) {
      // In ZOOD PDF itself, and from another app, where only the settings are known.
      for (const list of [entries(lang), []]) {
        const got = route(words, list);
        expect(got, `${lang}, ${list.length} commands`).not.toMatch(/setting:|page:/);
      }
    }
  });

  /**
   * Something asked of one thing on the page turned ZOOD itself: «خل العنوان أسود» made the whole app dark and
   * «خل العنوان بالإنجليزي» made it English, each at once and with a tick (the computer extra judge, 2027-01-01: 41
   * of 210 in this grid). Every thing with every change, so that the next thing is not missed for the last.
   */
  it('turns nothing of its own for what is asked of a thing on the page', () => {
    const taken: string[] = [];
    const things = ['العنوان', 'الفقرة', 'الجدول', 'التوقيع', 'الشعار', 'الكلمة', 'السطر الأول', 'الهامش', 'خلفية الصفحة', 'الملاحظات', 'الخانة', 'الختم', 'رقم الصفحة', 'اسم العميل', 'التاريخ', 'المبلغ', 'الصورة', 'تذييل الصفحة', 'شعار الشركة'];
    const parts = ['title', 'paragraph', 'table', 'signature', 'logo', 'word', 'first line', 'margin', 'page background', 'notes', 'cell', 'stamp', 'page number', "client's name", 'date', 'amount', 'picture', 'footer', 'company logo'];
    const asked = [
      'خل الكلام اللي فوق أسود', 'خل الكلام أحمر', 'خل الكلام اللي في الصفحة بالعربي', 'خل الملاحظات باللون الأخضر', 'make the notes green',
      'make the text at the top blue', 'turn the text at the top blue', 'make the text at the bottom bigger', 'change the text in the middle to arabic', 'make the writing under the picture black', 'make the words up there green', 'change the text on page 2 to red',
      'خل الكلام بالصفحة غامق', 'خل النص اللي فوق أزرق', 'غير لون الكتابة اللي تحت إلى أحمر', 'كبر الكلام اللي فوق', 'خل الكلام في أعلى الصفحة أسود', 'خل النص بالهامش بالعربي', 'خل الكلام تحت الصورة أبيض',
      'خل الكتابة اللي على الغلاف أكبر', 'make the text on the cover bigger',
      ...things.flatMap((one) => [`غير لون ${one} إلى أحمر`, `كبر ${one}`, `خل ${one} بالإنجليزي`, `صغر ${one} شوي`, `اخف ${one}`, `حط ${one} على اليمين`, `خل ${one} أسود`, `أبي ${one} يكون أكبر`]),
      ...parts.flatMap((one) => [`change the colour of the ${one} to red`, `make the ${one} bigger`, `put the ${one} in arabic`, `make the ${one} smaller`, `hide the ${one}`, `move the ${one} to the right`, `make the ${one} black`, `I want the ${one} in blue`]),
    ];
    for (const words of asked) for (const list of [entries('ar'), []]) {
      const got = route(words, list);
      if (/setting:|page:/.test(got)) taken.push(`${words} → ${got}`);
      // Nor is the view turned, as if the page had been asked for.
      if (/book:(?:zoom|tool-compress)/.test(got)) taken.push(`${words} → ${got}`);
    }
    expect([...new Set(taken)]).toEqual([]);
  }, 60_000);

  // One word in common was enough: «الصفحات» opened the page list, «أرقام» the page numbers, "documents" the library.
  it.each([
    ['ابي الصفحات صور', 'tool-export'], ['ابي أطمس أرقام الجوالات', 'tool-redact'], ['join these documents', 'tool-combine'], ['ضيف خانات تعبئة على الملف', 'tool-prepareForm'],
    ['fill this form with my details', 'tool-fillSign'], ['حط قفل على هالملف', 'tool-protect'],
  ])('"%s" is %s in ZOOD PDF', (words, id) => expect(route(words, entries('ar'))).toBe(`book:${id}`));

  it('guesses no command for one thing on the page that is to look otherwise, and still finds the one that puts it there', () => {
    for (const words of ['make this heading bigger', 'align the table to the left', 'move the date up', 'المبلغ خله أحمر', 'لو سمحت كبر الشعار', "change the manager's name to Sara"]) expect(route(words, entries('en')), words).toBe('MODEL');
    for (const [words, id] of [['put page numbers at the bottom', 'tool-pageMarks'], ['خل الخانات قابلة للتعبئة', 'tool-prepareForm'], ['اخف العنوان', 'tool-redact']] as const) expect(route(words, entries('ar')), words).toBe(`book:${id}`);
    expect(route('put my signature at the bottom', entries('en'))).toContain('tool-fillSign');
  });

  it('takes nothing that goes on to ask for something as said in passing', () => {
    const asked = ['good morning, make it dark', 'good night mode', 'go home', 'take me home', 'off', 'back', 'night', 'start with the home screen', 'going dark', 'get a bigger text', 'coming back to where I left off', 'الوضع الليلي', 'صباح الخير خل الوضع داكن', 'افتح الرئيسية', 'رجع الإعدادات'];
    expect(asked.filter(saidInPassing)).toEqual([]);
  });

  // "Open … files" with "at start" is about ZOOD opening, not about a file: the rule above took it away for a day.
  it.each(['open my last files at start', 'reopen my last files', 'open the last files when ZOOD starts', 'افتح آخر ملف عند التشغيل', 'افتح آخر الملفات عند التشغيل', 'رجع الملفات عند الفتح'])(
    '"%s" finds how ZOOD opens',
    (words) => {
      for (const lang of ['en', 'ar'] as const) for (const list of [entries(lang), []]) expect(route(words, list), `${lang}, ${list.length} commands`).toMatch(/^(?:offer.*)?setting:startWith/);
    },
  );

  it('never does what it was told not to', () => {
    for (const lang of ['en', 'ar'] as const)
      for (const words of [
        "don't delete page 3", "don't turn off auto save", "don't turn on dark mode", 'no undo', "don't go to page 5", "don't zoom in",
        "don't close the file", 'do not merge files', 'لا تحذف الصفحة ٣', 'لا تحفظ', 'لا تطبع', 'لا تسكر الملف', 'لا تروح للصفحة ٥', 'لا تفتح الاعدادات',
        'لا تشغل الوضع الليلي', "don't stop checking for updates", "don't pause running in the background", "don't quit saving automatically", "don't stop saving automatically", 'do not stop reading my answers aloud', 'never stop saving automatically', "don't ever hide the tools panel", 'لا توقف البحث عن التحديثات', 'save but don’t print', 'احفظ ولا تطبع',
      ]) {
        const got = route(words, entries(lang));
        expect(got === 'NOTHING' || got === 'MODEL', `${lang} ${words} → ${got}`).toBe(true);
      }
  });

  it('changes nothing for a question or a sentence that is not a request', () => {
    for (const words of ['print my name in bold', 'open the contract from yesterday', 'what does night reading do?', 'وش يسوي الحجب؟']) {
      const got = route(words, entries('en'));
      expect(got === 'MODEL' || got.startsWith('offer'), `${words} → ${got}`).toBe(true);
    }
  });
});

describe('Ask ZOOD knows every setting and command', () => {
  /** Rows of Settings that are not settings: links, the About page, help, permission states, actions on everything. */
  const NOT_SETTINGS = new Set([
    'ask.access.accessibility', 'ask.access.input', 'ask.access.screen', 'ask.settings.about', 'ask.settings.examples', 'ask.settings.practise',
    'fontLibrary.title', 'help.ideas', 'help.report', 'help.support', 'help.tour', 'prefs.aboutBuilder', 'prefs.aboutCompany', 'prefs.aboutEmail',
    'prefs.aboutLicence', 'prefs.aboutNotices', 'prefs.aboutPhone', 'prefs.aboutSupport', 'prefs.aboutWhat', 'prefs.clearAll', 'prefs.cloudDrives',
    'prefs.menuCommands', 'prefs.outputFolder', 'prefs.quick', 'prefs.shortcutsReset', 'quick.settings.howTo', 'readAloud.betterVoice',
    'support.tab.ask', 'support.tab.learn',
  ]);

  it('has a book entry for every row of Settings', () => {
    const pages = ['../settings/pages.tsx', './AskSettings.tsx'].map((file) => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n');
    const rows = new Set([...pages.matchAll(/label=\{t\('([a-zA-Z.]+)'\)/g)].map((match) => match[1]!));
    const known = new Set(SETTINGS_BOOK.map((entry) => entry.label as string));
    const missing = [...rows].filter((key) => !known.has(key) && !NOT_SETTINGS.has(key));
    expect(missing, 'Settings rows Ask ZOOD cannot reach: add them to SETTINGS_BOOK (settingsBook.ts)').toEqual([]);
  });

  it('has words for every menu command', () => {
    const model = readFileSync(new URL('../shell/menuModel.ts', import.meta.url), 'utf8');
    const ids = [...model.matchAll(/\bid: '([a-z-]+)'/g)].map((match) => match[1]!).filter((id) => !['app', 'file', 'edit', 'view', 'tools', 'help'].includes(id));
    const missing = ids.filter((id) => !BOOK_WORDS[id] && !['settings', 'quick-asks', 'ask-guide', 'always-ready', 'ai-chat'].includes(id));
    expect(missing, 'menu commands with no words in BOOK_WORDS (book.ts)').toEqual([]);
    expect(TOOLS.filter((tool) => !TOOL_WORDS[tool.id]).map((tool) => tool.id), 'tools with no words in TOOL_WORDS (book.ts)').toEqual([]);
  });
});
