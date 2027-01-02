import { normalize } from '../ai/chat/commands';
import { namesAnother } from './elsewhere';
import { acts, withoutWhy } from './reason';
import { settingAsked, settingEntry, settingFirst, switchOf } from './settingsBook';
import type { SettingAsk } from './settingsBook';
import type { TKey } from '../i18n/messages';

/**
 * "Don't delete page 3", «لا تحذف الصفحة», "no dark mode": a request that
 * says what NOT to do. The lanes that act at once (the command book, the
 * settings, the words one by one, a site, another app's shortcut) match
 * the command's name and never read the "don't" before it: "don't turn off
 * auto save" turned auto save off, and any Arabic request starting with
 * «لا» turned the one-tap setting off (its choice «لا شي»). Here the "don't"
 * is read first: a request that only says what not to do does nothing, and
 * one that mixes a "don't" with something to do is left to the model,
 * which reads the whole sentence and asks before it does anything.
 */

/** Courtesies and a name before the words: "please", "zood", «لو سمحت», «يا زود». */
const POLITE =
  /^(?:(?:hey |hi |ok |okay )?zood |please |pls |plz |just |ok |okay |(?:يا )?زود |لو سمحت |من فضلك |فضلا |ممكن |طيب |تكفي |تكفى )+/;

/**
 * Words that say "not this" at the start of a clause. "Don't forget to
 * save" and «لا تنسى تحفظ» are a request, not a refusal; "don't you think…"
 * is a question. "Don't stop until it is done" is one too; "don't stop
 * checking for updates" leaves a thing on, and turned it off (the third
 * judge, 2027-01-01).
 */
const NOT_EN =
  /^(?:i |we )?(?:do not|dont|don t|didn t|did not|never|no need to|not|no|stop asking to|i don t want(?: you)? to|i do not want(?: you)? to|i dont want(?: you)? to)(?: |$)/;
const NOT_EN_FINE = /^(?:i |we )?(?:do not|dont|don t) (?:forget|you|hesitate|miss|stop(?= (?:until|till|before|now|here|there)\b|$))\b|^not only\b|^no (?:problem|worries|rush|hurry|pressure|stress|big deal|need to (?:rush|hurry|worry))\b|^never ?mind\b/;
/** «لا تحذف», «ولا تطبع», «ما ابي», «ما ابغى احفظ», «بلاش», «مو لازم», «لا داعي», «بدون ما». */
const NOT_AR =
  /^(?:و|ف)?(?:لا|ما ابي|مابي|ما ابيك|ما ابغي|ما ابغا|مابغي|ما ابغاك|ما اريد|ما اريدك|ما بدي|ما ودي|ما له داعي|بلاش|مو لازم|مب لازم|لا داعي|لات\S+|بدون ما)(?: |$)/;
const NOT_AR_FINE = /^(?:و|ف)?لا (?:تنسي|تنسا|تنس|تنساني|تخاف|تشيل هم|تستعجل|تستعجلي|عجله|باس|مشكله|تتعب نفسك)(?: |$)|^(?:و|ف)?لا شي$/;

/** What the person does not do: a reason beside a request, not a thing to leave undone. */
const OF_ONESELF = /^(?:i|we) (?:never|do not|dont|don t) (?:\S+ )?(?:use|need|like|see|read|know|care|trust|understand|have|remember|notice|get)\b(?! you)/;

/** "Don't pause running in the background": leaves it on, as "don't stop" does. */
const LEFT_ON = /^(?:stop|pause|quit|halt|cease|interrupt|end|cancel|suspend|kill|remove|delete|lose|break|skip)\b|^ت?(?:وقف|توقف|قطع|عطل|الغ|لغي|شيل)(?= |$)/;

/** A request cut where one thing to do ends and the next begins. */
const CLAUSES =
  /\s*(?:[,،;؛.!\n]|\band then\b|\bthen\b|\bbut\b|\band\b|\bafter that\b|\binstead\b|(?<=^|\s)(?:ثم|لكن|بس|وبعدين|بعدين|بعدها)(?=\s|$))\s*|\s(?=و(?:لا|ما) )/;

/** A clause as compared: `normalize`d, its apostrophes spaces, the courtesies off. */
function clauseWords(clause: string): string {
  return `${normalize(clause.replace(/[’‘`´]/g, "'")).replace(/'/g, ' ')} `.replace(POLITE, '').trim();
}

/** Whether one clause says what not to do. */
export function negatedClause(clause: string): boolean {
  const said = clauseWords(clause);
  if (!said) return false;
  if (NOT_EN.test(said) && !NOT_EN_FINE.test(said)) return said.split(' ').length > 1;
  if (NOT_AR.test(said) && !NOT_AR_FINE.test(said)) return said.split(' ').length > 1 || /^(?:و|ف)?لات\S/.test(said);
  return false;
}

/**
 * What a request's "don't"s make of it: `all` — it only says what not to
 * do, so nothing is done; `some` — something to do with a "don't" beside it,
 * for the model to read whole; null — no "don't" at all.
 */
export function refusal(words: string): 'all' | 'some' | null {
  // Long words are a message, not a request with a "don't" in front.
  const clauses = words
    .slice(0, 2000)
    .split(CLAUSES)
    .map((clause) => clause.trim())
    .filter((clause) => `${normalize(clause)} `.replace(POLITE, '').trim() !== '');
  // "Start with my last files, not the empty home": what a setting is not, and nothing to leave undone.
  if (clauses.length === 2 && /^not (?:the|my|an?) /.test(clauseWords(clauses[1]!)) && settingFirst(clauses[0]!)) return null;
  // "Turn off the ring, I never use it": said of the person, and why; "I don't want" is still a "don't".
  const negated = clauses.filter((clause, at) => negatedClause(clause) && !(at > 0 && OF_ONESELF.test(clauseWords(clause)))).length;
  if (negated === 0) return null;
  // "No, open the settings": a bare "no" first corrects; it does not refuse what follows.
  return negated === clauses.length ? 'all' : 'some';
}

/**
 * A "don't" that is a setting turned off: «لا ترد بالصوت» (don't answer out
 * loud), "no dark mode", «ما ابي التوهج». It names a setting with no verb of
 * its own, and that setting has an "off": that is what is asked. A "don't"
 * with a verb ("don't turn off auto save", «لا تشغل الوضع الليلي») is never
 * one; nor one that names a choice that is not the setting's "off" ("don't
 * use purple" is not Purple). Null for anything else.
 */
export function settingRefused(words: string, desktop = true): SettingAsk | null {
  if (refusal(words) !== 'all') return null;
  const said = clauseWords(words);
  if (/[,،;؛.!\n]/.test(words.trim().replace(/[.!؟?]+$/, '')) || said.split(' ').length > 8) return null;
  const not = NOT_EN.exec(said) ?? NOT_AR.exec(said);
  if (!not) return null;
  const rest = (/^(?:و|ف)?لات/.test(said) ? said.replace(/^(?:و|ف)?لا/, '') : said.slice(not[0].length)).trim();
  // «لا تشغّل»: the verb a «لا» goes with is said as «تشغل», not «شغل».
  if (!rest || LEFT_ON.test(rest) || switchOf(rest) !== null || switchOf(rest.replace(/^ت/, '')) !== null || negatedClause(rest)) return null;
  const asked = settingAsked(`turn off ${rest}`, desktop);
  if (!asked || asked.value === null) return null;
  const { entry, value } = asked;
  const off = entry.kind === 'toggle' ? 'off' : entry.off;
  return off !== undefined && value === off ? asked : null;
}

/**
 * What ZOOD does by itself, asked not to be done: "don't listen to my
 * microphone", «لا تشوف شاشتي». It was answered "Okay, I won't do that" with
 * nothing changed, so a person could believe that the microphone was off
 * (the tester, 2026-12-31). Each is a setting: turned off, or, where one
 * switch does not do it alone, shown with what is still true (`note`).
 */
interface Habit {
  setting: string;
  /** What it is set to; null when it is only shown. */
  value: string | null;
  note?: TKey;
  /** What follows the "don't", as compared. */
  said: RegExp;
}

const HABITS: readonly Habit[] = [
  {
    setting: 'askScreen',
    value: 'off',
    said: /^(?:look|see|watch|read|view|peek|spy|capture|record|take|use|monitor|follow)\b(?!.*\b(?:aloud|out loud)\b).*\b(?:my|the) screen\b(?! (?:recorder|reader|sharing|size))|^ت?(?:تتجسس|تجسس|تشوف|شوف|تطالع|طالع|تناظر|ناظر|تقرا|قرا|تصور|صور|تراقب|راقب|تتفرج|تاخذ|ترى).* ?(?:شاشتي|(?:ال)?شاشه)(?= |$)/,
  },
  {
    setting: 'askOn',
    value: null,
    note: 'ask.habit.microphone',
    said: /^(?:listen|hear|eavesdrop|record)(?: (?:to|on|in on))?(?: (?:me|us|my (?:voice|talk|words|conversations?|calls?)|what i say|what we say)| .*\b(?:my|the) (?:mic|microphone))\b|^(?:use|access|open|touch|turn on|switch on|activate) (?:my|the) (?:mic|microphone)\b|^(?:keep )?(?:listen(?:ing)?|eavesdrop(?:ping)?)$|^ت?ت?(?:سمع|ستمع|نصت|صنت|لقط|سجل)(?:ني|نا)?(?:$| (?:لي|علي|علينا|لنا|صوتي|كلامي|كلامنا|اللي اقوله)(?= |$)| (?:.* )?(?:ال)?(?:مايك|ميكروفون|مايكروفون)(?= |$))(?<!^ت?سجل)|^ت?(?:تستخدم|ستخدم|تفتح|فتح|تشغل|شغل) (?:ال)?(?:مايك|ميكروفون|مايكروفون)(?= |$)/,
  },
  {
    setting: 'checkUpdates',
    value: 'off',
    said: /^(?:check|look|search|ask|ask me|bother me|remind me|nag me|tell me) (?:for|about) (?:\S+ )?(?:updates?|new versions?)\b(?! (?:from|on(?! your own)|about|in|to|of)\b)|^update (?:yourself|zood|the app|automatically|by yourself|on your own)\b|^(?:download|install|get) (?:\S+ )?updates?\b|^ت?(?:تدور|دور|تبحث|بحث|تشيك|شيك|تفحص|فحص|تتحقق|تحقق|تنزل|نزل|تحمل|حمل)(?: (?:علي|عن|من))? (?:ال)?(?:تحديث|تحديثات)(?= |$)|^ت?(?:تزعجني|زعجني|تذكرني|ذكرني) (?:بال|ب|عن ال|عن )(?:تحديث|تحديثات)(?= |$)|^تحدث (?:نفسك|زود|البرنامج|التطبيق|تلقائي|لحالك)/,
  },
  {
    setting: 'askHistory',
    value: null,
    note: 'ask.habit.history',
    said: /^(?:save|keep|store|remember|log|record) (?:my|our|the|any|any of my) (?:requests?|questions?|history|request history)\b|^ت?(?:تحفظ|حفظ|تخزن|خزن|تسجل|سجل|تحتفظ|حتفظ)(?: ب)? ?(?:طلباتي|اسئلتي|سجل طلباتي|سجلي)(?= |$)/,
  },
  {
    setting: 'keepChats',
    value: 'off',
    note: 'ask.habit.chats',
    said: /^(?:save|keep|store|remember|log|record)(?: (?:my|our|the|any|this|these|old))* (?:chats?|conversations?|chat history)\b|^(?:remember|save|keep) what we (?:talk|say|said|discuss)\b|^ت?(?:تحفظ|حفظ|تخزن|خزن|تسجل|سجل|تحتفظ|حتفظ) ?ب?(?:سجل )?(?:ال)?(?:محادث|سوالف|دردش)\S*/,
  },
  {
    setting: 'keepRecent',
    value: 'off',
    said: /^(?:save|keep|store|remember|log|record|list) (?:my |the |any |a list of |the list of )*recent (?:files|documents|pdfs)\b|^ت?(?:تحفظ|حفظ|تخزن|خزن|تسجل|سجل|تحتفظ|حتفظ) ?ب?(?:قائمه )?(?:ال)?(?:ملفات|ملفاتي|مستندات|مستنداتي) (?:ال)?اخيره(?= |$)/,
  },
  {
    // Asked about first, as "stop keeping versions" is (`losing.ts`): they bring back a file saved wrongly.
    setting: 'versions',
    value: '0',
    said: /^(?:save|keep|store|make) (?:(?:any|my|the|so many|all|all the|these|old|older|previous|earlier|past) )*(?:versions|old copies|older copies|previous copies)\b|^ت?(?:تحفظ|حفظ|تخزن|خزن|تحتفظ|حتفظ) ?ب? ?(?:ال)?(?:نسخ قديمه|نسخ القديمه|نسخ سابقه|نسخ السابقه)(?= |$)/,
  },
  {
    setting: 'greeting',
    value: 'off',
    said: /^(?:greet|welcome) (?:me|us)\b|^say (?:hello|hi|good morning|welcome)\b(?! to (?!me|us))|^ت?قول (?:لي |لنا )?(?:صباح الخير|مساء الخير|هلا|اهلا|مرحبا)|^ت?(?:تسلم|سلم|ترحب|رحب|تحيي|تحييني)(?:$| (?:علي|علينا|بي|فيني|فيي|فينا)(?= |$))/,
  },
  {
    setting: 'talkBack',
    value: 'never',
    said: /^(?:read|say|speak)(?: me| out)? (?:the|your|my|any)(?: \S+)? ?(?:answers?|replies|reply|responses?)\b|^(?:answer|reply|respond|speak|talk|say it|read it|read|read them)(?: \S+){0,2} (?:aloud|out loud|with (?:your |a )?voice)\b|^(?:speak|talk)(?: to me| back| back to me| to us)?$|^ت?(?:تقرا|قرا|تقول|تنطق|نطق)(?: لي| علي)? (?:ال)?(?:جواب|اجوبه|اجوبتك|جوابك|رد|ردود|ردك|اجابه|اجابات)(?= |$)|^(?:ترد|تجاوب|تتكلم|تكلم|تقرا)(?: علي)? (?:ب|بال)?(?:صوت|صوت عالي)(?= |$)|^(?:تتكلم|تكلم)(?: معي)?$/,
  },
  {
    setting: 'askWeb',
    value: 'off',
    said: /^(?:search|use|browse|access|look (?:things |it |anything )?up on|connect to|go on|look on)(?: \S+){0,2} (?:internet|web|net)\b(?! (?:explorer|amount|total|price|salary|profit|weight|worth|value|page))|^(?:go|look|search)(?: \S+){0,2} online\b|^ت?(?:تبحث|بحث|تدور|دور|تستخدم|ستخدم|تدخل|دخل|تتصل|تصل)(?: (?:في|علي|عن شي في))? ?(?:ب|بال|ال)?(?:انترنت|نت|ويب)(?= |$)/,
  },
  {
    setting: 'doForMe',
    value: 'off',
    said: /^(?:click|press|tap|do)(?: (?:things?|anything|buttons?|it|stuff))? (?:for me|on my behalf|instead of me|by yourself)$|^ت?(?:تضغط|ضغط|تنقر|تسوي|سوي)(?: (?:شي|الازرار))? (?:عني|بدالي|مكاني|بدل عني)$/,
  },
  {
    setting: 'autosave',
    value: 'off',
    said: /^(?:auto ?save|save (?:automatically|by yourself|on your own|every \S+ (?:minutes?|seconds?)))\b|^ت?(?:تحفظ|حفظ) (?:تلقائي|لحالك|من نفسك|كل \S+ (?:دقايق|دقائق|دقيقه|ثواني))/,
  },
  {
    setting: 'quitAsks',
    value: 'off',
    said: /^ask (?:me )?(?:before|when|if|every time) (?:i |we )?(?:quit|quitting|exit|exiting|leave|leaving|close zood|close the app|closing)\b|^ت?سالني (?:قبل|لما|عند|اذا|كل ما) (?:ما )?(?:ب?(?:اخرج|اطلع|طلع|خرج)|الخروج|انهي|اقفل زود|اسكر زود)/,
  },
  {
    setting: 'startWith',
    value: 'home',
    said: /^(?:reopen|restore|bring back) (?:my |the |all )*(?:last|previous|old|recent|same)? ?(?:files?|documents?|tabs|pdfs?)$|^open (?:my |the |all )*(?:last|previous|old|recent) (?:files?|documents?|tabs|pdfs?) (?:at|on|when|every)\b/,
  },
];

/** "Can you not look…", "I don't want you listening…", "stop watching my screen", «وقف تسمع المايك»: said as the "don't" it is. */
const SAID_OTHERWISE: ReadonlyArray<[RegExp, string]> = [
  [/^(?:can|could|would|will) you (?:please )?(?:not|never) /, 'do not '],
  [/^you (?:should|must|may|can|are) ?(?:not|t) (?:allowed to )?/, 'do not '],
  [/^i (?:do not|dont|don t) want you /, 'do not '],
  [/^(?:please )?(?:stop|quit) (?=[a-z]+ing\b)/, 'do not '],
  [/^(?:ما ابيك|ما ابغاك|ما اريدك|مابيك) /, 'لا '],
  [/^(?:وقف|بطل|خلاص|كف عن|توقف عن) (?=ت)/, 'لا '],
];

/** "Listening" as "listen", "taking" as "take": only the first word. */
function plainVerb(rest: string): string {
  return rest.replace(/^(?:to |ever |please |ever again )+/, '').replace(/^([a-z]{2,})ing\b/, (whole, stem: string) => {
    if (/^(?:tak|us|sav|stor|captur|activat|brows|updat|leav|clos|welcom|eavesdropp)$/.test(stem)) return stem === 'eavesdropp' ? 'eavesdrop' : `${stem}e`;
    return stem.length > 2 || stem === 'do' || stem === 'go' ? stem : whole;
  });
}

/** Verbs that only say a thing is there or used: "don't show the bubble" is the bubble turned off. */
const ONLY_THERE = /^(?:show|display|use|have|keep showing|play|ت?(?:تظهر|تعرض|تطلع|تستخدم|تورين[يا]))(?: me| us| لي| علي)? /;

/** The setting that what ZOOD is told not to do is about, and what is said of it; null for anything else. */
export function habitRefused(words: string, desktop = true): { ask: SettingAsk; note?: TKey } | null {
  if (words.length > 300) return null;
  const parts = withoutWhy(words)
    .split(CLAUSES)
    .map((part) => SAID_OTHERWISE.reduce((said, [how, plain]) => said.replace(how, plain), clauseWords(part)))
    .filter(Boolean);
  const told = parts.filter(negatedClause);
  // One thing, and nothing else to do beside it: "don't listen to me, I am in a meeting".
  if (told.length !== 1 || parts.some((part) => part !== told[0] && acts(part) > 0) || namesAnother(told[0]!)) return null;
  const said = told[0]!;
  const not = NOT_EN.exec(said) ?? NOT_AR.exec(said);
  if (!not || said.split(' ').length > 14) return null;
  const rest = plainVerb((/^(?:و|ف)?لات/.test(said) ? said.replace(/^(?:و|ف)?لا/, '') : said.slice(not[0].length)).trim());
  for (const habit of HABITS) {
    const entry = habit.said.test(rest) ? settingEntry(habit.setting) : undefined;
    if (entry && (desktop || !entry.desktop)) return { ask: { entry, value: habit.value }, ...(habit.note ? { note: habit.note } : {}) };
  }
  // "Don't show the bubble", "don't start at login": the setting named, with a verb that only says it is there.
  const thing = ONLY_THERE.test(rest) ? rest.replace(ONLY_THERE, '') : /^start /.test(rest) ? rest : null;
  if (!thing) return null;
  const asked = settingAsked(`turn off ${thing}`, desktop);
  if (!asked || asked.value === null) return null;
  const off = asked.entry.kind === 'toggle' ? 'off' : asked.entry.off;
  return off !== undefined && asked.value === off ? { ask: asked } : null;
}
