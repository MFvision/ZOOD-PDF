import { normalize } from '../ai/chat/commands';
import { asksToRemember } from './agent';

/**
 * Requests for something no setting does: a file sent, opened or put away,
 * a person called, a fact remembered. They share words with settings
 * ("recent files", "email", "remember where I was"), and the lanes that
 * find a setting by its words took them for one: "send this file to Ahmed
 * by email" was offered "Clear recent files", and "put the files back as
 * they were" opened Reset all settings (2026-12-31). The verb the request
 * starts with, and what it is done to, say it is not about ZOOD's settings;
 * the tools and the models read it instead. A request that says "setting"
 * is about Settings all the same.
 */

const SETTING = /\bsettings?\b|\bpreferences?\b|اعداد|الضبط/;

/** What may stand before the verb: "please", "can you", "I want you to", «لو سمحت», «ابيك». */
const BEFORE =
  /^(?:(?:hey|hi|ok|okay|zood|please|pls|just|now|also|and|then|can you|could you|would you|will you|i want you to|i want to|i need to|i need you to|i'd like to|help me|let's|lets|زود|يا زود|لو سمحت|من فضلك|فضلا|ممكن|ابي|ابغي|ابيك|ابغاك|اريد|اريدك|تقدر|الحين) )+/;

// The person's own files and papers. "Files" alone is also what settings are about ("open files in tabs").
const FILES_EN = String.raw`(?:files?|documents?|docs?|pdfs?|folders?|downloads?|desktop|papers?|invoices?|contracts?|letters?|reports?|receipts?|photos?|pictures|screenshots?)`;
const FILES_AR = String.raw`(?:ال|لل)?(?:ملف|ملفات|ملفاتي|مستند|مستندات|مستنداتي|مجلد|مجلدات|تنزيلات|تنزيلاتي|سطح المكتب|فاتوره|فواتير|عقد|عقود|تقرير|تقارير|خطاب|ايصال|صور|اوراق)`;
/** One of them, pointed at: "this file", "the last document", "my invoice". */
const ONE_EN = String.raw`(?:this|that|these|those|the|my|all|all my|all the)(?: \S+)? ${FILES_EN}`;

const ENGLISH = new RegExp(
  `^(?:${[
    // Sent to someone, or someone reached.
    String.raw`(?:send|email|e-mail|mail|forward|share|text|message|whatsapp) (?!me\b|your\b|settings\b|reports?$|usage\b|crash)\S`,
    String.raw`(?:reply|respond) (?:to|and|that)\b`,
    String.raw`(?:tell|inform|notify) (?!me\b|us\b|zood\b|it\b|windows?\b)\S`,
    // Mail is not ZOOD's, nor are the passwords of other accounts.
    String.raw`(?:show|open|find|get|check|clear|delete|read)(?: me)? (?:my |the |all )*(?:(?:last|latest|recent|new|unread|old) )?(?:e-?mails?|inbox|messages|mail)\b`,
    String.raw`(?:reset|change|recover|forgot) (?:my |the )?(?:\S+ )?password (?:for|of|to|on|in) (?!this\b|it\b|(?:the|my) (?:file|pdf|document)\b)\S`,
    String.raw`make (?:the )?(?:font|text|words|letters) (?:of|in) (?:this|the|my) (?:e-?mail|message|letter|reply)\b`,
    String.raw`(?:call|phone|ring up|dial) (?!it\b|me\b|remote\b|control\b)\S`,
    // Put on a calendar, paid, bought.
    String.raw`(?:book|schedule|cancel) (?:a|an|the|my) \S`,
    String.raw`(?:pay|buy|purchase)\b`,
    String.raw`order (?:a|an|some|me)\b`,
    // Opened: one of the person's own files, by which it is.
    String.raw`(?:open|show|bring up|get)(?: up| me)? (?:the|my|that) (?:last|latest|newest|recent|most recent|previous|same) ${FILES_EN}\b(?! list)`,
    String.raw`(?:open|bring up)(?: up| me)? (?:the|my|that|this) (?:invoice|contract|letter|report|receipt|document)\b`,
    String.raw`(?:reopen|find) (?:the|my|that) (?:\S+ )?${FILES_EN}\b`,
    // The computer's own, and other accounts.
    String.raw`set (?:a|an|the|my) (?:alarm|timer|reminder)\b`,
    String.raw`sign (?:me )?(?:in|out)\b`,
    // Put away, or back.
    String.raw`(?:tidy|clean|sort|organi[sz]e|arrange)(?: up| out)? (?:my|the|this|these|all)?(?: \S+){0,2} ?${FILES_EN}\b`,
    String.raw`undo (?:(?:the |that |my |last )*(?:tidy|tidying|sorting|move)|what you did)\b`,
    String.raw`(?:put|return|move|bring|get)(?: back)? ${ONE_EN}\b.*\b(?:back|were|was|before|to (?:the|my|a)\b|into|in (?:the|my|a) )`,
    String.raw`(?:copy|move|rename|delete|remove|trash|upload|download) ${ONE_EN}\b(?! list)`,
    String.raw`note (?:that|down)\b`,
  ].join('|')})`,
);

const ARABIC = new RegExp(
  `^و?(?:${[
    String.raw`(?:ارسل|ارسلي|ارسله|ارسلها|ابعث|ابعثه|ابعثي|طرش|رسل|شارك|شاركه)(?:ل[يهـ]?|لي|له|لها|لهم)? \S`,
    String.raw`(?:دز|دزه|دزها) \S`,
    String.raw`(?:حول|وجه|مرر)(?: لي)? (?:هذا |هذه |هذي )?(?:ال)?(?:ايميل|رساله|بريد|محادثه)`,
    String.raw`رد (?:علي|ع) (?!ب)\S`,
    String.raw`(?:اتصل|دق|كلم|راسل) (?:ب|علي |ل)?\S`,
    String.raw`(?:بلغ|خبر) (?!عن)\S`,
    String.raw`(?:وريني|ورني|اعرض|افتح|طلع|امسح|احذف|اقرا)(?: لي)? (?:(?:اخر|احدث|كل) )?(?:ال)?(?:ايميل|ايميلات|ايميلاتي|بريد|بريدي|رسائل|رسايل|رسائلي)(?= |$)`,
    String.raw`(?:غير|بدل|استرجع|نسيت) (?:كلمه|رمز|باسورد)(?: ال)?(?: ?(?:مرور|سر|سري))? (?:حق|حقت|لل|ل|مال|علي|في)\S*`,
    String.raw`(?:احجز|ادفع|سدد|اشتر|اشتري|اطلب)(?: لي)? \S`,
    String.raw`(?:افتح|افتحلي|طلع|جيب|هات)(?: لي)? (?:اخر|احدث|اول) (?:ملف|مستند|عقد|فاتوره|تقرير|شي)`,
    String.raw`(?:افتح|افتحلي|طلع|جيب|هات)(?: لي)? (?:ال)?(?:ملف|مستند|عقد|فاتوره|تقرير)(?: \S+)? ?(?:الاخير|الاخيره|السابق|السابقه|امس|حق|اللي|الي)`,
    String.raw`(?:افتح|افتحلي|طلع|جيب|هات)(?: لي)? (?:ال)?(?:فاتوره|عقد|تقرير|خطاب)(?= |$)`,
    String.raw`(?:رتب|رتبلي|نظم|نظف|فضي|فرغ|فرز|افرز|صنف)(?: لي)?(?: \S+){0,2}? ${FILES_AR}(?= |$)`,
    String.raw`(?:رجع|رجعلي|ارجع|اعد|رد)(?: لي)? (?:(?:هذا|هذه|هذي|كل) )?${FILES_AR}(?= |$)`,
    String.raw`(?:انقل|انسخ|احذف|امسح|ارفع|حمل|نزل|شيل|حط)(?: لي)? (?:(?:هذا|هذه|هذي|كل|اخر) )?${FILES_AR}(?= |$)(?! الاخيره$| الاخيره من)`,
    String.raw`(?:غير|عدل|بدل) اسم ${FILES_AR}(?= |$)`,
  ].join('|')})`,
);

/** "Remember my …", «تذكر رقمي»: a fact about the person, not where a file was left ("remember my zoom"). */
const MY_FACT = /^(?:remember|save|keep) (?:my|that my) (?:\S+ )*(?:is|=)\b/;

/**
 * How ZOOD itself starts: "open my last files at start", «رجع الملفات عند
 * الفتح». It is a setting, though it speaks of files opened; for a day the
 * rules above took it away (2026-12-31).
 */
const AT_START =
  /\b(?:at|on|upon|after|every) (?:the )?(?:start|startup|start up|launch|opening|time)\b|\bwhen(?:ever)? (?:it|zood|zood pdf|the app|the program|i open (?:it|zood|the app)) ?(?:opens|starts|launches|is opened)?\b|(?:عند|مع|وقت) (?:ال)?(?:تشغيل|فتح|بدء|بدايه|اقلاع|افتتاح)(?= |$)|(?:لما|اذا|كل ما) (?:افتح|يفتح|يشتغل|اشغل)(?= |$)|^(?:re-?open|restore|bring back) (?:my |the |all )*(?:last|previous|recent) (?:files|documents|tabs)$/;

/** Whether `words` ask for something that no setting of ZOOD's does. */
export function asksSomethingElse(words: string): boolean {
  const said = normalize(words).replace(BEFORE, '');
  if (!said || SETTING.test(said) || AT_START.test(said)) return false;
  if (ENGLISH.test(said) || ARABIC.test(said) || MY_FACT.test(said)) return true;
  return /^(?:remember (?:that|i|i'm|he|she|we|they|his|her)|remind me|don ?t forget|make a note|keep in mind)\b|^و?(?:ذكرني|ذكريني|تذكر|لا تنس|سجل عندك|احفظ)/.test(said) && asksToRemember(said);
}
