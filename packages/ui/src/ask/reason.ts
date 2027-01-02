import { normalize } from '../ai/chat/commands';
import { fuzzyPick } from './fuzzy';
import { opensPdfs, settingAsked, settingFirst, settingsPageAsked } from './settingsBook';
import { JUDGED, strangeWords } from './vocabulary';

/**
 * What a request asks for, without why. "Stop the animations, they make me
 * dizzy", «خل الثيم داكن راسي يعورني», "use English, my boss is foreign":
 * the reason is about the person, and its words are any words at all. Read
 * with the rest, one of them ("dizzy") made a setting unknown, and a long
 * reason hid the setting's name in the length of the sentence (2026-12-31).
 *
 * A list of reasons never ends, so it is not looked for: what is looked for
 * is the part that names a setting by itself, with a new sentence beside it.
 */

/**
 * "Use dark mode instead of light", «عربي بدل الإنجليزي»: the other choice is
 * named beside the one that is wanted, and it was the one taken (2027-01-02).
 * «بدل» is "change" as well, at the beginning of what is asked for.
 */
const INSTEAD_EN = / (?:instead of|rather than) (?=\S)/;
const INSTEAD_AR = / (?:بدلا? (?:من|عن|ما)|عوضا? عن|(?<=\S+ \S+ )بدل) (?=\S)/;

/** From these words on, to the end, a request says why, or what it is compared with ("like a browser"; never "I would like"). */
const WHY_EN = [
  String.raw`\b(?:because|cause|cuz|coz|since|so that|in case|otherwise)\b`,
  String.raw`\bso (?:i|my|it|they|we|people)\b`,
  // "In Arabic even when the PDF is English", "my last files, not the empty home": what it is not, or whatever else is so.
  String.raw`\b(?:even|no matter) (?:when|if|though|what|where)\b|\balthough\b|(?<!\b(?:is|are|do|does|did|if|or|why)) not (?:the|my|an?) (?=\S)`,
  String.raw`(?<!\b(?:i|you|we|would|d|id|looks?|feels?|don t|dont)) (?:like|just like|the way) (?=\S)`,
];
const WHY_AR = [String.raw`(?:^| )(?:عشان|علشان|لان|لاني|لانه|لانها|لانهم|بسبب|حتي ما|حتي لو|حتي اذا|مو ال(?=\S+ )|مو|زي|مثل|كاني|كانه) (?=\S)`];

/** People, times and tasks something is done for: they have no settings of their own. "For the wedding" is not among them. */
const PEOPLE =
  'father|dad|mother|mom|mum|parents?|wife|husband|son|daughter|kids?|child|children|family|brother|sister|grandpa|grandma|grandfather|grandmother|uncle|aunt|boss|manager|colleagues?|co-?workers?|team|staff|employees?|friends?|guests?|visitors?|clients?|customers?|everyone|auditors?|lawyers?|accountants?|secretary|ceo|director|engineers?|teachers?|students?|inspectors?|investors?|tenants?|partners?';
const TASKS_EN = 'meetings?|presentations?|reports?|calls?|trip|flight|exam|class|lecture|interview|demo|deadline|work|office|night|evening|ramadan';
const TASKS_AR = 'اجتماع|اجتماعات|تقرير|عرض|مكالمه|سفر|رحله|اختبار|محاضره|مقابله|دوام|شغل|مكتب|ليل|رمضان|عمل';
const FOR_PEOPLE_EN = new RegExp(String.raw` for (?:(?:my|our|the|his|her) )?(?:old |young |little )?(?:${PEOPLE})\b`, 'g');
const FOR_TASK_EN = new RegExp(String.raw` for (?:(?:my|our|the|this|a|an) )(?:\S+ )?(?:${TASKS_EN})$`);
const FOR_TASK_AR = new RegExp(String.raw` (?:ل|لل)(?:${TASKS_AR})(?: ال\S+)?$`);

/** What is thought of it, left at the end: «طف الترحيب مزعج», "turn it off, annoying". */
const JUDGED_LAST = new RegExp(String.raw`(?: (?:very|so|too|really|جدا|مره|annoying|${JUDGED.split(/\s+/).join('|')}))+$`);

const DO_EN = 'turn|switch|shut|make|change|fix|set|put|hide|show|remove|stop|disable|enable|use|open|reopen|keep|start|reduce|slow|speed|give|choose|pick|move|save|read';
const DO_AR = 'طف|طفي|اطف|اطفي|وقف|غير|عدل|شيل|كبر|صغر|خل|خلي|اخف|بدل|حول|شغل|افتح|اعرض|حط|استخدم|رجع|احفظ|خفف|قلل';

/** Trouble said first, then what to do about it: "the greeting is childish, turn it off", «الشفافية تزعجني طفها». */
const THEN_DO_EN = new RegExp(
  String.raw`^(?:the |this |these |those |your )?(\S+(?: \S+){0,3}?) (?:is|are|looks?|gives?|makes?|hurts?|annoys?|distracts?|bothers?|shows? up|keeps?)\b.* (${DO_EN}) (?:it|them|this|that)\b(.*)$`,
);
const THEN_DO_AR = new RegExp(String.raw`^(\S+(?: \S+)?) [تي][ء-ي]{2,}(?:ني|نا|ها)?(?: \S+)? (${DO_AR})(?:يها|يه|ها|هم|ه)(?= |$)(.*)$`);
/** Where what is asked for starts, after something said about the person: "my eyes hurt | use night reading". */
const DO_NEXT = new RegExp(String.raw`(?:^| )(?=(?:(?:please|can you|could you|لو سمحت|ممكن) )?(?:${DO_EN}|${DO_AR}|${DO_AR.split('|').map((verb) => `${verb}ه`).join('|')})(?= |$))`, 'g');

/** "Instead of light | use dark", «بدل الفاتح | خل الثيم داكن». */
const INSTEAD_FIRST = new RegExp(String.raw`^(?:instead of|rather than|بدلا? من|بدل) (?:\S+ ){1,4}?(?=(?:${DO_EN}|${DO_AR}) \S)`);

/** What begins a new sentence: someone, or something with its article. */
const BEGINS_EN = /^(?:(?:and |but |so )?(?:i|im|ive|id|we|he|she|it|its|they|theyre|people|everyone|nobody|my|our|his|her|their) \S|(?:this|that|these|those|there|everything|the|when|while) \S+ \S)/;
/** A word that is not an end: what follows belongs to it. "The voice on | my alexa", "the theme of | the party". */
const GOES_ON_EN = /(?:^| )(?:in|on|of|for|from|to|at|with|inside|into|by|and|or|the|a|an|my|this|that|your|is|are|when|while|if|turn|switch|change|set|make|use|put|show|hide|open|keep|stop|start|read|save|up|do|does|did|can|could|will|would|should|how|what|which|who|why|where|not|dont|t)$/;
/** «في الجوال», «للواتساب», «حق السيارة»: said of the setting itself, and so what it belongs to. */
const JOINS_AR = /^(?:في|علي|على|من|حق|حقت|مال|الي|عن|مع|و|او|لل\S+|بال\S+|ل|ب|لما|اذا|عند|كل|اللي|الي)(?: |$)|^لل\S|^بال\S/;
/** «لغة | الجوال»: with no article, a name takes the next word as its owner. A choice («داكن», «عربي») does not. */
const OWNED_AR = /(?:^| )(?:ثيم|لغه|لون|الوان|صوت|شكل|خط|حجم|وضع|اعدادات|شاشه|خلفيه|اسم|ايقونات|ازرار|شريط|نافذه|نوافذ|ملفات|تحديثات|تحديث|اختصار|حركه|حركات|قائمه|ادوات|محادثات|سجل|ترحيب|في|علي|من|الي|عن|ال|غير|حول|بدل|خل|خلي|شغل|طف|طفي|وقف|كبر|صغر|شيل|حط|افتح|اعرض)$/;

/** What a person asks to be done, beyond changing a setting: two of these are two requests. */
const WORKS_EN = 'save|print|send|email|mail|convert|translate|summari[sz]e|write|draft|reply|answer|explain|rename|compress|merge|combine|split|sign|copy|paste|close|delete|clear|search|find|look|tell|call|remind|create|build|add|rotate|protect|lock|share|scan|zoom|go|fill|check|list|draw|play';
const ACT_EN = `${DO_EN}|${WORKS_EN}`;
const ACT_AR = `${DO_AR}|اطبع|ارسل|ابعث|ترجم|لخص|اختصر|اكتب|رد|اشرح|سم|سمي|اضغط|ادمج|قسم|وقع|انسخ|الصق|سكر|اقفل|قفل|احذف|امسح|ابحث|دور|قل|قول|ذكر|ذكرني|اتصل|سو|سوي|اعمل|اضف|ضيف|دور|احم|شارك|صور|عب|عبي|روح|جهز|عطني|جيب|حول|لف`;
const ACTS_FIRST = new RegExp(String.raw`^(?:(?:please|pls|can you|could you|zood|just|also|then|and|so|لو سمحت|ممكن|زود|وبعدين|بعدين|ثم|كمان) )*و?(?:${ACT_EN}|${ACT_AR})(?:ها|ه|هم|لي)?(?= |$)`);
const ACTS_JOINED = new RegExp(String.raw`(?: (?:and|then|also|plus|ثم|بعدين|وبعدين|كمان|وكمان)(?: please| then| also)? | و)(?:${ACT_EN}|${ACT_AR})(?:ها|ه|هم|لي)?(?= |$)| (?:${WORKS_EN}) (?:it|them|this)(?= |$)`, 'g');

/** «أفتح عقد واحد»: "I open", by its hamza; without it, «افتح» asks for it. Said out, as it is lost once normalized. */
const I_DO_AR = /(\S\s+)أ(?=(?:فتح|شتغل|سوق|ستخدم|شوف|قر[أا]|كتب|حتاج|نسى|طبع|داوم|سمع|ركز|لبس|سافر|درس|دور|قارن|حس|عرف|قدر|رسم|كلم|خاف|ضيع|راجع|كره|حب|تعب|سكره|نام|داوم)(?:ه|ها|هم)?(?:\s|$))/g;
/** "The web search for the assistant", «بحث الإنترنت حق المساعد»: whose it is, and never the assistant itself, which was turned off (the third judge, 2026-12-31). */
const WHOSE = /(?<= \S+ \S+) (?:for|of|in|from|حق|حقت|مال|تبع|في) (?:the (?:voice )?assistant|ask zood|(?:ال)?مساعد(?: ال?صوتي)?|اسال زود)$/;
const saidOut = (words: string) => normalize(words.slice(0, 500).replace(I_DO_AR, '$1انا ا'));

/** How many things `words` ask to be done. */
export function acts(words: string): number {
  return words
    .split(/[,،.;؛!?؟\n]+/)
    .map(saidOut)
    .reduce((count, part) => count + (ACTS_FIRST.test(part) ? 1 : 0) + [...part.matchAll(ACTS_JOINED)].length, 0);
}

/** Whether `said` names a setting by itself, in words that are all of ZOOD's. */
function stands(said: string): boolean {
  // Another program is named in it («بدل إيدج»), and it is ZOOD's own setting all the same.
  if (opensPdfs(said)) return true;
  if (strangeWords(said).length > 0) return false;
  const asked = settingAsked(said);
  return Boolean(asked && (asked.value !== null || settingFirst(said))) || Boolean(settingsPageAsked(said)) || fuzzyPick(said, []) !== null;
}

/**
 * Whether what is left before "instead of" chooses something of ZOOD's own. A
 * setting it would only show is no choice: "put my name | instead of Sara's"
 * is about a page (2027-01-02).
 */
function chooses(said: string): boolean {
  if (!stands(said)) return false;
  const near = fuzzyPick(said, []);
  const asked = settingAsked(said) ?? (near?.kind === 'setting' ? near.ask : null);
  return opensPdfs(said) || (asked ? asked.value !== null : !settingsPageAsked(said));
}

/** The part of `said` that names a setting by itself, beside a sentence about something else; or null. */
function askedPart(said: string, arabic: boolean): string | null {
  const words = said.split(' ');
  // A question is asked whole: "what language do | they speak in Brazil".
  if (words.length > 24 || /^(?:what|which|who|why|how|where|when|is|are|does|do|did|ما|ماذا|وش|ايش|ليش|لماذا|هل|كيف|كم|متي|مين) /.test(said)) return null;
  // Asked first, the reason after: the longest beginning that stands.
  for (let at = words.length - 1; at >= 2; at -= 1) {
    const [before, after] = [words.slice(0, at).join(' '), words.slice(at).join(' ')];
    const alone = words.length - at > 1 || /^[تي][ء-ي]{2,}(?:ني|نا)$/.test(after);
    const apart = arabic
      ? /^انا \S/.test(after) || (alone && !JOINS_AR.test(after) && !OWNED_AR.test(before))
      : BEGINS_EN.test(after) && !GOES_ON_EN.test(before);
    if (apart && acts(after) === 0 && stands(before)) return before;
  }
  // The reason first, then what to do.
  for (const match of said.matchAll(DO_NEXT)) {
    const after = said.slice(match.index).trim();
    if (said.slice(0, match.index).split(' ').length >= 2 && after.includes(' ') && stands(after)) return after;
  }
  // Not one setting for sure, but all in ZOOD's words, and a sentence of its own after it: left to be offered.
  for (let at = words.length - 2; at >= 3; at -= 1) {
    const [before, after] = [words.slice(0, at).join(' '), words.slice(at).join(' ')];
    if ((arabic ? /^(?:انا|عندي|ما|النت|الناس|[ء-ي]{3,}ي) \S/.test(after) && !JOINS_AR.test(after) && !OWNED_AR.test(before) : BEGINS_EN.test(after) && !GOES_ON_EN.test(before)) && acts(after) === 0 && strangeWords(before).length === 0) return before;
  }
  return null;
}

/**
 * `words` cut to what is asked for, when that is one of ZOOD's settings. The
 * same words when there is no reason in them, or nothing of ZOOD's.
 */
export function withoutReason(words: string): string {
  if (last?.words !== words) last = { words, said: asked(words) };
  return last.said.asked;
}

/** The words with no reason that is said as one ("because …"), but whatever else is said beside the request still there. */
export function withoutWhy(words: string): string {
  withoutReason(words);
  return last!.said.whole;
}

/**
 * Whether `words` are one setting and why, however many sentences: "dark
 * mode please, the screen is too bright at night". Nothing else in them is
 * asked to be done, so there is nothing for the planner to find.
 */
export function oneWithAReason(words: string): boolean {
  if (words.length > 500 || acts(words) > 1) return false;
  const only = withoutReason(words);
  if (only !== words) return stands(normalize(only));
  // Found with its reason beside it as well: still one thing, when the rest is a sentence of its own.
  const said = saidOut(words);
  return askedPart(said, /[ء-ي]/.test(said)) !== null;
}

/** "Can you set the language to English?", «ممكن تغير الثيم»: asked as a question, and wanted done. */
const CAN_YOU = /^(?:(?:hey|hi|zood|please) )*(?:can|could|would|will) you |^(?:ممكن|تقدر|تقدرين) /;

export function asksForASetting(words: string): boolean {
  return words.length <= 500 && CAN_YOU.test(normalize(words)) && settingFirst(withoutReason(words));
}

/** The request read last: each lane asks about the same one. */
let last: { words: string; said: { whole: string; asked: string } } | null = null;

function asked(words: string): { whole: string; asked: string } {
  const first = saidOut(words);
  const whole = first.replace(WHOSE, '').replace(INSTEAD_FIRST, '');
  if (!whole) return { whole: words, asked: words };
  const arabic = /[ء-ي]/.test(whole);
  let said = whole;
  for (const why of arabic ? WHY_AR : WHY_EN) {
    const at = said.search(new RegExp(why));
    if (at > 0 && said.slice(0, at).trim().includes(' ')) said = said.slice(0, at).trim();
  }
  // «الصفحات مثل الكتاب»: what it is to be like is the choice itself, and no reason.
  if (said !== whole && !stands(said) && stands(whole)) said = whole;
  // Cut only where a setting is left: "a landscape page instead of a portrait one" is none.
  const wanted = said.slice(0, Math.max(0, said.search(arabic ? INSTEAD_AR : INSTEAD_EN))).trim();
  if (wanted.includes(' ') && chooses(wanted)) said = wanted;
  // «داكن بدل فاتح»: a choice alone. «ممكن بدل الثيم» asks for a change.
  const alone = /^(?!ممكن|زود|اب[يغ]|ابغي|ابغا|رجاء|طيب|الحين|يالله|بس)(\S+) (?:instead of|rather than|بدلا?(?: من| عن)?) (?!ال)\S+$/.exec(said)?.[1];
  if (alone) said = alone;
  said = arabic ? said.replace(FOR_TASK_AR, '') : said.replace(FOR_PEOPLE_EN, '').replace(FOR_TASK_EN, '');
  // "From now on", «من اليوم»: always so, which every setting is.
  said = said.replace(/ (?:from (?:now|today) on|from now|من اليوم|من الحين|من اليوم ورايح|من الحين ورايح|من الان)$/, '');
  const judged = said.replace(JUDGED_LAST, '');
  if (judged.includes(' ')) said = judged.replace(/(?: (?:it|they|this|that))? (?:is|are)$/, '');
  // "Call me Abu Khalid": the name is any word; never "call me a taxi" or "call me back".
  said = said.replace(/^((?:please )?call me|نادني|ناديني|سمني) (?!(?:an?|back|later|when|if|at|on|in|by|now|tomorrow|today|after|before|again|لما|اذا|بعد|بكره|علي)(?: |$))(?!\d)\S+(?: \S+){0,2}$/, '$1');
  const all = said;
  if (!stands(said)) {
    const turned = (arabic ? THEN_DO_AR : THEN_DO_EN).exec(said);
    const next = turned ? (/^ ?(?:on|off|up|down)\b/.test(turned[3]!) ? `${turned[2]}${turned[3]} ${turned[1]}` : `${turned[2]} ${turned[1]}${turned[3]}`) : null;
    said = askedPart(said, arabic) ?? next ?? said;
  }
  return { whole: all, asked: said === first ? words : said };
}
