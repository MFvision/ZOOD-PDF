import { namesOf, stepFor } from './book';
import type { BookEntry, BookStep } from './book';
import { asksItsOwn, choiceNames, choiceSaid, onePdf, plain, says, SETTINGS_BOOK, switchOf } from './settingsBook';
import type { SettingAsk, SettingEntry } from './settingsBook';
import { translate } from '../i18n/messages';
import { normalize } from '../ai/chat/commands';

/**
 * The last way Ask ZOOD finds a command or a setting before any model is
 * asked: by its words, one by one, not as a whole phrase. Every command of
 * the book and every setting is known by the words of all its names; a
 * request is matched to the one whose words cover most of what was said,
 * the rarer words counting more ("lock it with a password": "password" is
 * Protect's alone). It answers only when one is clearly ahead, so "save
 * my work" is Save, and a request that could be two things is left to the
 * models, or to the person.
 */

/** Words that say nothing of which: "please", "it", "the", "لي". */
const STOP = new Set(
  (
    'the a an my me it its this that these those to of in on for with please i want no not dont don would like can could you your be is are was ' +
    'and or at by from into up out now just some bit little so do does let lets im id ' +
    'لا ما مو لي في علي على من الي الى عن هذا هذي هذه ذا ابي ابغي ابغى ابيك ممكن لو سمحت فضلك من فضلك يا زود zood شوي الحين الان'
  ).split(' '),
);

/** A word as compared: plurals and endings off ("passwords" → "password", "حوّله" → "حول"). */
export function stem(word: string): string {
  if (/^[a-z]+$/.test(word)) {
    if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
    if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
    if (word.length > 4 && word.endsWith('es') && !word.endsWith('ses')) return word.slice(0, -1);
    if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
    return word;
  }
  let arabic = word;
  if (arabic.length > 4) arabic = arabic.replace(/(?:ها|هم|كم|نا)$/, '');
  if (arabic.length > 3) arabic = arabic.replace(/ه$/, '');
  if (arabic.length > 4) arabic = arabic.replace(/^(?:ل|ب)(?=ل?[^ا])/, '');
  return arabic;
}

/** The words of `text` that count, as compared. */
export function wordsOf(text: string): string[] {
  return plain(text.replace(/-/g, ' '))
    .split(' ')
    .filter((word) => word.length >= 2 && !STOP.has(word))
    .map(stem);
}

/**
 * Words that say what to do or to what, or how much and when, and not which
 * setting: on their own they point to none. "Open WhatsApp" shares "open" with five settings and
 * was offered three of them.
 */
const WEAK = new Set(
  wordsOf(
    'on off open show get give find see look bring go put take make set turn switch change use keep save copy move add remove delete clear start stop close lock undo return restore attach ' +
      'name names number numbers sign where file files document documents pdf word folder computer mac pc device app window screen page last latest first new next back again thing things everything all one same way day yesterday today work other ' +
      'افتح افتحلي يفتح تفتح ينفتح عند اعرض ورني وريني عطني هات جيب حط خل خلي شيل غير بدل حول شغل طف طفي وقف سكر اقفل قفل احفظ انسخ انقل اضف امسح احذف رجع ارجع استرجع اعد سوي اللي سويته ' +
      'وين واحد ملف الملف ملفات الملفات مستند المستند مجلد المجلد جهاز الجهاز كمبيوتر برنامج نافذه شاشه الشاشه صفحه اخر الاخير الاخيره اول جديد كل شي مره مثل زي كان كانت امس اليوم ' +
      // And those a choice is made of, which everyone says all day: "say it again" set the page order ("As the
      // document says"), and "none of them" stopped the keeping of versions (the third judge, 2027-01-01).
      'say says more most choose pick under below above beside without with only hold drop forget never always often nothing none several question ask real actual whole full long short ten hundred type typing current original between when if then yes sure system systems ' +
      'نظام انسي انسى كما لهذا او اكثر اقل ملفين تحت فوق جنب كلها كله اختار بنفسي لحاله لحالها وحده شي شيء ولا بدون عندما لما دايما دائما ابدا كلام الكلام الحالي الاصلي الحقيقي الفعلي كامله كامل طويله طويل قصير العمل خمس عشره ميه مئه ميتين مئتين دقيقه دقايق دقائق اسالني سوال طلب يسمعني اكلمك',
  ),
);

/**
 * A thing of the document in hand: its pages, its words, what it is to become. Asked of one of these, the words
 * below say what is to be done to it: "make the page bigger" was offered the ring's size, "number the pages" the
 * number of undo steps, and «دور الصفحات لليمين» set the reading direction (2027-01-01: about 30 of 279 ordinary
 * requests for a tool were offered a setting, or opened one).
 */
const IN_DOCUMENT =
  /\b(?:pages?|files?|pdfs?|documents?|contracts?|reports?|letters?|headings?|paragraphs?|tables?|lines?|invoices?|scans?|scanned|powerpoint|signature|sign|password)\b|(?:^| )(?:و|ب|ل)?(?:ال|هال|لل)?(?:ملف|ملفات|ملفين|مستند|مستندات|صفحه|صفحات|صفحتين|ورقه|عقد|تقرير|فاتوره|خطاب|عنوان|فقره|جدول|سطر|كلمه|نسخه|باسورد|pdf|وورد|بوربوينت|word|اكسل|excel)(?= |$)|(?:^| )حجمه(?= |$)/;
/** ZOOD itself named, so that what it has may be meant. */
export const IN_THE_APP = /\b(?:in|of|for) (?:the )?(?:app|zood|program)\b|\bzood'?s\b|\bthe app'?s\b|(?:^| )(?:(?:ب|ل)?(?:ال)?(?:برنامج|تطبيق)|زود)(?= |$)/;
const OF_THE_DOCUMENT = new Set(
  wordsOf(
    'page pages number numbers name names id read reading show layout order direction left right bigger smaller larger large small size reduce each every each as same view arrange pick cut copies two black colour color own open opening window windows ' +
      'صفحات الصفحات الصفحه صفحتين رقم ارقام اسم اسماء اكبر اصغر كبر صغر حجم حجمه مقاس كبير صغير عرض العرض ترتيب رتب اتجاه يمين لليمين اليمين يسار لليسار اليسار نسخه نسخ له لها بعض مع كم خط الخط اسود',
  ),
);

/** A setting's name, and a word of everyone's day: "just got home" was offered the sections of Home (2027-01-01). */
const LOOSE = new Set(wordsOf('home night time ليل الليل ليله الليله ليلي وقت الوقت بيت البيت'));

/** "Start on the home page", «يفتح على الرئيسية»: how ZOOD opens, asked for with a verb of its own. */
const STARTS = /\b(?:start|open|begin|launch)s?\b|(?:^| )(?:ابدا|ابدي|يبدا|افتح|يفتح)(?= |$)/;

/** "mdoe" for "mode", "purpel" for "purple": one letter more, less, other or changed about, in a word of four or more. */
function slipOf(word: string, meant: string): boolean {
  if (word.length < 4 || meant.length < 4 || Math.abs(word.length - meant.length) > 1) return false;
  let at = 0;
  while (at < word.length && word[at] === meant[at]) at += 1;
  const [left, right] = [word.slice(at), meant.slice(at)];
  return left.slice(1) === right.slice(1) || left.slice(1) === right || left === right.slice(1) || (left[0] === right[1] && left[1] === right[0] && left.slice(2) === right.slice(2));
}

/** Asked for, and not told of: "make it green", "I want purple", «خله اخضر». "I need a glass" is no look of the app. */
const ASKS_FOR =
  /\b(?:change|set|switch|turn|make|use|enable|show|put|choose|pick|go|want|prefer|would like|d like|give|try|keep|fit|stop|please|automatically|don t|dont)\b(?!(?: me)? (?:an?|some) )|(?:^| )(?:غير|غيري|بدل|عدل|حول|خل|خلي|خله|خليه|خلها|اجعل|شغل|فعل|حط|حطه|اختار|اختر|رجع|رجعه|ابي|ابغي|ابغى|ابيه|استخدم|لون|سوه|سويه|لا|وقف|بدون|تلقائي|لو سمحت|من فضلك|تكفي)(?= |$)/;
/** Said of someone or something: "my car is red", "I read a book". */
const TELLS_OF = /\b(?:i|he|she|we|they|my|his|her|our|their|an?|is|are|was|were|am|has|have|had)\b|(?:^| )(?:كان|كانت|هو|هي|عندي)(?= |$)/;

/**
 * Whether a setting known here only by a word of one of its choices is what
 * is asked for. "My flight was long" put all the tools in the sidebar and
 * "my car is red" changed the accent colour, each with a tick (the third
 * judge, 2027-01-01): the choice's name was the only word any setting had.
 * So it has to be asked for, or be all that was said.
 */
function choiceAskedFor(one: Candidate, words: string, said: readonly string[], sure: boolean): boolean {
  if (one.kind === 'book') return true;
  if (asksItsOwn(plain(words))) return false;
  const entry = one.entry as SettingEntry;
  // "Light" is in "light mode", and is a choice all the same.
  const choices = new Set((entry.choices ?? []).flatMap(choiceNames).flatMap(wordsOf));
  const own = new Set(ownNames(entry).flatMap(wordsOf).filter((word) => !choices.has(word)));
  // Only "home", "night" or "time" is shared: «الليلة طويلة» names no night reading, "night reading" and "make it a night look" do.
  if (said.every((word) => !one.words.has(word) || WEAK.has(word) || LOOSE.has(word)) && !ASKS_FOR.test(normalize(words)) && !STARTS.test(normalize(words)) && !said.every((word) => one.words.has(word))) return false;
  if (entry.kind !== 'choice' || said.some((word) => own.has(word) && !WEAK.has(word))) return true;
  if (entry.byName) return false;
  const asked = normalize(words);
  // A word that is not its own, and no slip of one that is, is about something else: «ابي نظام يمشي مع الفريق كله» is no look of ZOOD's.
  const other = said.filter((word) => !one.words.has(word) && !WEAK.has(word) && !ASKS_FOR.test(word) && ![...one.words].some((own) => slipOf(word, own)));
  if (other.length > 1 || (sure && other.length === 1 && said.filter((word) => one.words.has(word)).length < 2)) return false;
  if (ASKS_FOR.test(asked)) return true;
  return !TELLS_OF.test(asked) && said.every((word) => one.words.has(word) || WEAK.has(word));
}

interface Candidate {
  kind: 'book' | 'setting';
  entry: BookEntry | SettingEntry;
  words: Set<string>;
}

/** What the setting itself is called, without its choices. */
function ownNames(entry: SettingEntry): string[] {
  const names = entry.names.filter((name) => !name.startsWith('!'));
  return entry.unnamed ? names : [...names, translate('en', entry.label), translate('ar', entry.label)];
}

function settingNames(entry: SettingEntry): string[] {
  const choices = (entry.choices ?? []).flatMap(choiceNames).filter((name) => !/^\d+$/.test(name));
  return [...ownNames(entry), ...choices];
}

/** What was picked: a command to run, or a setting with its choice (null: shown). */
export type Picked = { kind: 'book'; step: BookStep } | { kind: 'setting'; ask: SettingAsk };

/** To be done at once: the share of what was said the best must cover, and how far ahead of the next it must be. */
const SURE_COVER = 0.6;
const SURE_AHEAD = 0.15;
/** To be offered as a choice: the least share covered. */
const OFFER_COVER = 0.4;
/** What a word no command knows ("bluetooth", «واتساب») counts for: it is what the request is about, and none of these. */
const UNKNOWN = 1;
/** The most choices offered. */
const MOST = 3;

interface Ranked {
  picked: Picked;
  id: string;
  cover: number;
  score: number;
  /** Asked for, where only a choice of it is named (`choiceAskedFor`). */
  meant: boolean;
  /** And with nothing beside it that is something else, so that it may be done and not only offered. */
  sure: boolean;
}

/** The commands and settings (`settings` false: the commands alone) the words point to, best first, each with how sure. */
export function fuzzyRank(words: string, entries: readonly BookEntry[], desktop = true, settings = true): Ranked[] {
  // More than ten words, or a page of the same few, is a message, not a command.
  if (words.length > 500) return [];
  const said = [...new Set(wordsOf(words))];
  if (said.length === 0 || said.length > 10) return [];
  const candidates: Candidate[] = [
    ...entries.filter((entry) => entry.enabled).map((entry) => ({ kind: 'book' as const, entry, words: new Set(namesOf(entry).flatMap(wordsOf)) })),
    ...SETTINGS_BOOK.filter((entry) => settings && (!entry.desktop || desktop)).map((entry) => ({ kind: 'setting' as const, entry, words: new Set(settingNames(entry).flatMap(wordsOf)) })),
  ];
  // Rarer words count more: a word every command has says little of which.
  const weight = (word: string) => {
    const count = candidates.filter((one) => one.words.has(word)).length;
    return count === 0 ? 0 : Math.log(1 + candidates.length / count);
  };
  const weights = said.map(weight);
  const inDocument = IN_DOCUMENT.test(onePdf(normalize(words))) && !IN_THE_APP.test(normalize(words));
  const asked = plain(words);
  // Words that point to none by themselves, here; where a setting's own name is said whole ("page order"), it is meant.
  const weak = (word: string, entry: BookEntry | SettingEntry) =>
    WEAK.has(word) || (inDocument && OF_THE_DOCUMENT.has(word) && !('names' in entry && ownNames(entry).some((name) => name.includes(' ') && says(asked, name))));
  // Words no command knows count against all.
  const whole = weights.reduce((sum, value) => sum + (value || UNKNOWN), 0);
  // How much of what was said each covers, and, between those that cover as much, how little else it is:
  // "save my work" is Save, whose words are few, before "save results", one word of many.
  return candidates
    .map((one) => {
      const matched = said.reduce((sum, word, index) => sum + (one.words.has(word) ? (weights[index] ?? 0) : 0), 0);
      const own = [...one.words].reduce((sum, word) => sum + weight(word), 0);
      const cover = matched / whole;
      return { one, cover, score: cover * 0.75 + (own ? matched / own : 0) * 0.25 };
    })
    .filter((row) => row.cover >= OFFER_COVER && (row.one.kind === 'book' || said.some((word) => !weak(word, row.one.entry) && row.one.words.has(word))))
    .sort((a, b) => b.score - a.score)
    .map((row) => ({ picked: pickedOf(row.one, words, said), id: row.one.entry.id, cover: row.cover, score: row.score, meant: choiceAskedFor(row.one, words, said, false), sure: choiceAskedFor(row.one, words, said, true) }));
}

/** What is asked for before "instead of": the rest names what is not wanted. */
const WANTED = /^(\S+ \S.*?) (?:instead of|rather than|بدلا? (?:من|عن|ما)|بدل) \S/;

/** The one command or setting the words clearly point to, to be done at once; null when none is clearly ahead. */
export function fuzzyPick(words: string, entries: readonly BookEntry[], desktop = true, settings = true): Picked | null {
  const [best, next] = fuzzyRank(words, entries, desktop, settings);
  if (!best || best.cover < SURE_COVER || !best.sure) return null;
  if (next && best.score - next.score < SURE_AHEAD) return null;
  // "Show me the shortcuts instead of the tour" started the tour (2027-01-02).
  const wanted = best.picked.kind === 'book' ? WANTED.exec(normalize(words))?.[1] : undefined;
  if (wanted && fuzzyRank(wanted, entries, desktop, settings)[0]?.id !== best.id) return null;
  return best.picked;
}

/** The few the words could mean, to be offered as a choice ("Did you mean…"), or none. */
export function fuzzyOffers(words: string, entries: readonly BookEntry[], desktop = true, settings = true): Picked[] {
  const rows = fuzzyRank(words, entries, desktop, settings);
  const first = rows.find((row) => row.meant);
  const wanted = first?.picked.kind === 'book' ? WANTED.exec(normalize(words))?.[1] : undefined;
  const without = wanted ? fuzzyRank(wanted, entries, desktop, settings) : rows;
  // The best of them is what is not wanted: what is left before it is asked instead.
  return (without.find((row) => row.meant)?.id === first?.id ? rows : without).filter((row) => row.meant).slice(0, MOST).map((row) => row.picked);
}

function pickedOf(one: Candidate, words: string, said: readonly string[]): Picked {
  if (one.kind === 'book') return { kind: 'book', step: stepFor(one.entry as BookEntry, words) };
  const entry = one.entry as SettingEntry;
  if (entry.kind === 'show') return { kind: 'setting', ask: { entry, value: null } };
  const asked = switchOf(words);
  if (entry.kind === 'choice') {
    // A choice named in full first; then "off" or "on"; then a choice by one of its words.
    const switched = asked === 'on' ? entry.on : asked === 'off' ? entry.off : undefined;
    const chosen = choiceSaid(entry, plain(words)) ?? switched ?? choiceByWord(entry, said);
    if (chosen) return { kind: 'setting', ask: { entry, value: chosen } };
  }
  if (entry.kind === 'toggle') return { kind: 'setting', ask: { entry, value: asked } };
  const value = asked === 'on' ? entry.on : asked === 'off' ? entry.off : undefined;
  return { kind: 'setting', ask: { entry, value: value ?? null } };
}

/** A choice named by one of its words: "purple" → Purple. */
function choiceByWord(entry: SettingEntry, said: readonly string[]): string | null {
  const hits = (entry.choices ?? []).filter((choice) => choiceNames(choice).some((name) => wordsOf(name).some((word) => said.includes(word))));
  return hits.length === 1 ? (hits[0]?.value ?? null) : null;
}
