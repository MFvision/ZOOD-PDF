/**
 * Requests about words, not about ZOOD: "summarize this email", "write a
 * reply", "اكتب رد مهذب", "what should I do?", "make it more formal". They
 * go to the model with the window's words, never to Settings or the word
 * matcher, which once took "write a reply" for the double-tap setting
 * (its name has "reply" in it) and "make it more formal" for the tab bar.
 * A request that says "setting" is about Settings, and is left to them.
 */

import { toolCommand } from './agent';

/** Lower case, without Arabic's marks and with one alef; «ى» kept, so «رد على» is not «رد علي». */
function simple(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/\s+/g, ' ')
    .trim();
}

const SETTING = /\bsettings?\b|\bpreferences?\b|اعداد/;

const ENGLISH = new RegExp(
  [
    String.raw`\b(?:write|draft|compose|reply|respond|summar(?:y|ies|i[sz]e\w*)|translate|rewrite|rephrase|reword|paraphrase|proofread|shorten|analy[sz]\w*|tl;?dr)\b`,
    String.raw`\bmake (?:it|this|that|the (?:reply|email|message|text|answer))\b.*\b(?:shorter|longer|formal|friendl\w*|polite\w*|nicer|kinder|clearer|simpler|professional|casual|warmer|firmer)\b`,
    String.raw`\bfix (?:my |the |this )?(?:grammar|spelling|typos?|wording)\b`,
    String.raw`\b(?:tone|to-?do|todo|action items?|key points|calendar|reminder|deadlines?)\b`,
    String.raw`\b(?:extract|pull out|get|list|find)\b.*\b(?:dates?|names|numbers|amounts|phone numbers|emails|addresses|points)\b.*\b(?:from|in) (?:this|it|that|the (?:email|message|text|page))\b`,
    // Another language for a letter is a translation; ZOOD's own language was changed at once (2026-12-31).
    String.raw`\blanguage (?:of|in) (?:this|that|the|my) (?:\S+ )?(?:e-?mail|message|letter|text|reply|report|document|file)\b`,
    String.raw`\bwhat (?:should|do) i (?:do|say|answer|reply|write)\b`,
    String.raw`\bwhat (?:is|does) (?:this|that|it) (?:email|message|letter|text|say|mean)\b`,
    String.raw`\bwhat do you think\b|\bis (?:this|it) (?:a )?(?:scam|fake|phishing|spam|safe)\b`,
  ].join('|'),
);

const ARABIC = new RegExp(
  [
    String.raw`(?:^| )(?:اكتب|اكتبي|اكتبلي|اكتب لي|صيغ|ردلي|رد لي|جاوب|جاوبه|جاوبها|جاوبهم|لخص|لخصلي|ملخص|تلخيص|ترجم|ترجملي|اختصر|صحح|حلل|حللي|انصحني|نسق)(?= |$)`,
    String.raw`(?:^| )رد (?:عليه|عليها|عليهم|على|ع)(?= |$)`,
    String.raw`صياغه|صياغة|نبره|نبرة|رسمي|بلطف|مهذب|المطلوب مني|مهام|تقويم|موعد`,
    String.raw`(?:^| )لغ[هة] (?:هذا |هذه |هذي )?(?:ال)?(?:ايميل|رسال[هة]|خطاب|نص|رد|تقرير|مستند|ملف)(?= |$)`,
    String.raw`(?:^| )(?:وش|ايش|ماذا) (?:اسوي|اسويه|افعل|ارد|اكتب|يقول|يقصد|تقصد|رايك)(?= |$)`,
    String.raw`احتيال|نصب|المواعيد|التواريخ`,
  ].join('|'),
);

/** An app's button named alone: "reply all" presses Reply all, it asks for nothing to be written. */
const BUTTON_ALONE = /^(?:reply|reply all|reply to all|compose|forward|respond)$/;

/** Whether `words` ask for something done with words (written, summed up, read, judged), not with ZOOD. */
export function asksAboutWords(words: string): boolean {
  const said = simple(words);
  if (!said || SETTING.test(said) || BUTTON_ALONE.test(said)) return false;
  return ENGLISH.test(said) || ARABIC.test(said);
}

// Named things to be written or said: a joke, a sentence. No setting has such a name.
const TEXT =
  /\b(?:sentences?|paragraphs?|jokes?|riddles?|poems?|haikus?|story|stories|essays?|lyrics|captions?|slogans?|headlines?|tweets?|examples?|synonyms?|phrases?|proverbs?|quotes?|excuses?|greetings?)\b|(?:^| )(?:ال)?(?:جمل[هة]|نكت[هة]|نكت|لغز|الغاز|قص[هة]|قصص|قصيد[هة]|شعر|عبار[هة]|عبارات|فقر[هة]|مثال|امثل[هة]|مرادف|حكم[هة]|تهنئ[هة]|معايد[هة]|دعاء|اقتباس|مقال)(?= |$)/;

// Something set out or told in words. "Start with the first point and explain it" opened the setting
// for how ZOOD starts, and «معلومات عن فتح مكة» was offered the ones with "open" in them (2026-12-31).
const TOLD =
  /\b(?:explain|elaborate)\b|^(?:please )?(?:make|create|build|give|write|draw|prepare)(?: me| us)? (?:an? |the )?(?:\S+ )?(?:list|table|summary|outline|timeline|comparison|plan|schedule|routine|itinerary) (?:of|with|for|from) (?!contents\b)|(?:^| )(?:معلومات|نبذ[هة]|تفاصيل) عن (?=\S)|^(?:حدثني|حدثنا|كلمني|خبرني|اخبرني|تكلم|تحدث|سولف|احك|احكي)(?: لي)? (?:عن|على) (?=\S)|^(?:سو|سوي|اعمل|جهز|عطني|اعطني|ابي|ابغى)(?: لي)? (?:ال)?(?:جدول|قائم[هة]|ملخص|مقارن[هة]|خط[هة]) (?=\S)/;
/** Made as a file by a tool, not written in the answer. */
const AS_FILE = /\b(?:excel|xlsx|word|docx|power ?point|pptx|pdf|file)\b|اكسل|وورد|بوربوينت|ملف/;

// A part of a text to be written, and text given to be worked on. "Start with an introduction" opened the
// setting for how ZOOD starts, "order these numbers: 3 1 2" was offered three, and "add a closing line here"
// waited under "I can't do that for you" (the tester, 2026-12-31).
const WORKED = new RegExp(
  [
    String.raw`^(?:please )?(?:add|put|insert|include|write|give|start|begin|open|end|finish|close)(?: me| it)?(?: (?:with|by|on))?(?: \S+){0,3}? (?:introductions?|intro|conclusions?|bullet points|(?:closing|opening|ending|thank[- ]?you|polite) (?:line|remark|words|note))\b`,
    String.raw`^(?:please )?(?:turn|change|put|make|convert|rewrite|order|sort|arrange|rank|count|add up|sum|round|correct|shorten|expand|simplify|capitali[sz]e|alphabeti[sz]e|reverse) (?:this|these|that|those|it|the following)(?! (?:on|off)\b)(?: (?!pages?\b|files?\b|pdfs?\b|documents?\b|tabs?\b|slides?\b)[^\s:]+){0,6} ?: ?\S`,
    String.raw`\b(?:past|present|future) (?:tense|perfect|continuous)\b|\b(?:in)?to bullet points\b|\bpassive voice\b`,
    String.raw`^و?(?:ضيف|اضف|حط|ابد[اي]|ابدئي|اختم|اختمي|انه|سو|سوي|عطني|اعطني|ابي|ابغى)(?: لي)? (?:ب|بال|ال)?(?:مقدم[هة]|خاتم[هة]|افتتاحي[هة]|تمهيد)(?= |$)`,
    String.raw`^و?(?:رتب|حول|غير|صحح|عد|اجمع|اعكس|قرب|اختصر|بسط|خل)(?: لي)? (?:هذا|هذه|هذي|ذي|التالي|الاتي)(?: (?!(?:ال)?(?:صفح|ملف|مستند|تبويب))[^\s:]+){0,6} ?: ?\S`,
    // «اكتبها بالعربي»: the text in front, in Arabic; no setting writes.
    String.raw`^(?:لو سمحت |ممكن )?و?(?:اكتب|اكتبي|تكتب|صيغ|ترجم)(?:ه|ها|هم)(?: لي)? (?:بال|بلغ|ب)\S+`,
    String.raw`(?:^| )(?:للماضي|للمضارع|لصيغ[هة] الماضي|بصيغ[هة] الماضي|على شكل نقاط)(?= |$)`,
  ].join('|'),
);

/** "Hide the greeting", "stop greeting me": ZOOD's own words on its first screen, not a greeting to write. */
const ITS_GREETING = /^(?:please )?(?:turn|switch|hide|show|stop|disable|enable|remove|keep)\b.*\bgreetings?\b|\bgreetings?\b.*\b(?:turn|switch) it (?:on|off)$|\bgreetings?\b.*\b(?:hide|stop|remove|disable) it$/;

/** Whether what is asked for is itself something to write or say: "a polite sentence to…", «عطني نكتة», "a list of what is done". */
export function asksForText(words: string): boolean {
  const said = simple(words);
  return !SETTING.test(said) && !ITS_GREETING.test(said) && (TEXT.test(said) || WORKED.test(said) || (TOLD.test(said) && !AS_FILE.test(said)));
}

const READ_OUT =
  /\bread (?:this|it|that|me|the (?:email|message|page|text|letter|article|reply))\b|\bread (?:aloud|out)\b|(?:^| )(?:اقرا|اقرالي|اقراه|اقراها)(?= |$)/;

/** "Read this to me", «اقرأ لي هذا»: the window's words said aloud. */
export function asksToReadOut(words: string): boolean {
  const said = simple(words);
  return !SETTING.test(said) && READ_OUT.test(said);
}

const WORLD = /^(?:how (?:many|much|long|old|far)|when (?:is|are|was|does|did|will)|tell me (?:a|about)|كم |متى |قل لي |قول لي )/;

/** A question about the world, not a command: "how many days until Ramadan", «متى العيد». */
export function asksTheWorld(words: string): boolean {
  return WORLD.test(simple(words));
}

const QUESTION =
  /^(?:how|what|whats|why|who|whom|whose|where|when|which|is|are|can|could|should|would|will|does|did|explain|tell me|give me|teach me|ideas?|suggest|recommend|define|compare|plan)\b|[?؟]$|^(?:كيف|وش|ايش|شو|ليش|لماذا|ماذا|ما هو|ما هي|ماهو|ماهي|مين|من هو|من هي|متى|وين|اين|هل|كم|اشرح|علمني|عطني|اعطني|اقترح|انصحني|قارن)(?= |$)/;
/** Words that point at something in front of the person: the screen, a window, their files or a message. */
const HERE =
  /\b(?:this|that|these|those|here|screen|window|page|tab|button|menu|click|selected|file|files|folder|email|message|pdf|document|see|look|showing|picture|image|photo|error|my (?:computer|mac|pc|laptop))\b|(?:^| )(?:هذا|هذي|هذه|هاذا|هذاك|هنا|شوف|تشوف|الصوره|الصورة|الخطا|جهازي|الشاشه|الشاشة|النافذه|النافذة|الصفحه|الصفحة|الزر|اضغط|الملف|الملفات|المجلد|الايميل|الرساله|الرسالة|المستند)(?= |$)/;

/** Whether the words are about what is in front of the person (the window, a file, a message): answering needs it. */
export function pointsHere(words: string): boolean {
  return HERE.test(simple(words)) || asksAboutWords(words) || asksToReadOut(words);
}

/**
 * A question for a general assistant, about the world and not about the
 * screen: "what is the weather like in winter?", "how do I set up a company
 * hub?", «كيف أبدأ مشروع؟». It is answered in words by the best model, with
 * no picture of the screen and no window text (a picture made the small
 * model answer about the screen, or say it could only help with PDFs, and
 * reading it was most of the wait), and never taken for a tool or a setting.
 */
export function asksAGeneralQuestion(words: string): boolean {
  const said = simple(words).replace(/[.!…]+$/, '');
  if (!said || SETTING.test(said) || HERE.test(said)) return false;
  // "Type my usual greeting": wanted where the person writes, not as an answer.
  if (asksAboutWords(words) || asksToReadOut(words) || /^(?:please )?(?:type|insert|paste) /.test(said)) return false;
  // «ممكن تضغط الملف؟»: a tool asked for politely; the question mark made it one to answer in words (2027-01-01).
  if (toolCommand(words) !== null) return false;
  return QUESTION.test(said) || asksTheWorld(words) || (TEXT.test(said) && !ITS_GREETING.test(said));
}
