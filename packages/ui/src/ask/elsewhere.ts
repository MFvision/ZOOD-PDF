import { normalize } from '../ai/chat/commands';
import { asksToRemember } from './agent';
import { asksOfAPart, wantsItOtherwise } from './parts';
import { acts, withoutReason, withoutWhy } from './reason';
import { settingFirst } from './settingsBook';
import { strangeWords } from './vocabulary';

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
    String.raw`(?:book|schedule|cancel) (?:me |us )?(?:a|an|the|my) \S`,
    String.raw`(?:pay|buy|purchase)\b`,
    String.raw`order (?:a|an|some|me)\b|order (?:the|my) (?!tools|sections|buttons|sidebar|tabs|pages|cards)\S`,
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
    // Said by how many: the command to print is "print this".
    String.raw`print (?:\S+ ){1,3}(?:cop(?:y|ies)|times)\b`,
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

/**
 * Said in passing, and the whole of what was said: a greeting, coming and
 * going, or that there is no hurry. "Good night" was offered night reading,
 * "heading home now" the sections of Home, and "take your time" how results
 * are saved (the third judge, 2027-01-01). "Good morning, make it dark" goes
 * on to ask for something, and is not this.
 */
const AFTER_EN = String.raw`(?: (?:now|soon|then|all|everyone|everybody|guys|team|zood|friend|my friend|dear|there|to you|today|tonight|tomorrow|later|please|again|for now|for today|for the day|early|late|in a (?:bit|minute|while)|with (?:it|this|that)))*`;
const PASSING_EN = new RegExp(
  String.raw`^(?:(?:ok|okay|alright|well|so|right|thanks|thank you|hey|hi|hello|anyway|and|please) )*(?:${[
    String.raw`good (?:morning|evening|night|afternoon|day)`,
    String.raw`night night|(?:good ?)?bye(?: bye)?|see (?:you|ya)|take care|sleep well|sweet dreams|talk (?:to you )?(?:later|soon|tomorrow)`,
    String.raw`have a (?:good|nice|great|lovely|safe|pleasant) \S+`,
    String.raw`(?:(?:i m|i am|we re|we are|just|now|i ll be|i will be) )*(?:about to (?:go|leave|head)|gonna (?:go|leave|head)|going|heading|leaving|off|on (?:my|our|the) way|driving|walking|coming|getting|signing off)(?: (?:back|off|out|over|to|for|the|a|my|on))*(?: (?:home|bed|sleep|lunch|dinner|breakfast|work|office|airport|gym|mosque|meeting|prayers?|pray|class|school|break|coffee|holiday|vacation))?`,
    String.raw`(?:i|we) (?:have|need|got|ve got|must|should|better) (?:to )?(?:go|leave|run|head)(?: (?:back|off|out|to|the))*(?: (?:home|bed|sleep|work|office))?`,
    String.raw`(?:(?:i ll|i will|i m|i am|we ll|we will) )?(?:be )?(?:right )?back(?: in (?:a |an |about |\S+ )?(?:few )?(?:sec|second|minute|min|hour|bit|moment|five|ten|twenty|thirty|\d+)s?)?`,
    String.raw`(?:(?:i m|i am|we re|we are|let s|time to) )?call(?:ing)? it (?:a|the) (?:day|night|week)`,
    String.raw`(?:(?:i m|i am|we re|we are) )?(?:(?:a bit|a little|just|already) )?running (?:out of time|late|behind|short of time)`,
    String.raw`(?:i m|i am|we re|we are) (?:(?:back|finally|already|safely) )?home`,
    String.raw`(?:happy|merry|blessed) (?:new year|birthday|anniversary|eid|ramadan|christmas|friday|weekend)|(?:eid|ramadan) (?:mubarak|kareem)`,
    String.raw`time (?:to (?:go|leave|head|sleep)|for (?:bed|lunch|dinner|home|me to go))(?: home)?`,
    String.raw`take (?:your|all the|as much)(?: own)? time(?: (?:you (?:need|want|like)|as you (?:need|want|like)))?|(?:there s |there is |i m in |i am in )?no (?:rush|hurry|pressure|stress)(?: at all)?|(?:not|i m not|i am not) in a (?:hurry|rush)|at your (?:own )?pace|when(?:ever)? you (?:can|like|want|are ready|re ready|have (?:the )?time|get (?:a|the) chance)`,
  ].join('|')})${AFTER_EN}$`,
);
const PASSING_AR = new RegExp(
  String.raw`^(?:(?:طيب|يلا|خلاص|شكرا|هلا|اوكي|حسنا|انا|احنا|نحن|الحين|الان|و) )*(?:${[
    String.raw`كل (?:عام|سنه) و(?:انت|انتي|انتم|انتو|الجميع) (?:بخير|طيب|طيبه|طيبين)|(?:عيد|عيدكم|رمضان|جمعه) (?:مبارك|مباركه|كريم)|(?:برجع|راجع|راجعه|ارجع) بعد \S+(?: (?:دقايق|دقائق|دقيقه|ساعات|ساعه|ثواني))?|(?:صباح|مساء) (?:الخير|النور|الورد)|تصبح(?:ي|ين|ون|وا)? علي خير|ليله سعيده|مع السلامه|في امان الله|الي اللقاء|(?:ا|ن)شوفك(?:م)?(?: علي خير)?|(?:الله )?يعطيك العافيه|الله يعافيك|السلام عليكم|(?:اهلا|هلا)(?: والله| وسهلا)?`,
    String.raw`(?:رايح|رايحه|رايحين|طالع|طالعه|طالعين|ماشي|ماشيه|راجع|راجعه|راجعين|مروح|مروحه|بروح|بطلع|بمشي|برجع|بارجع|باروح|بنام|بانام|نازل|نازله|بنروح|بنطلع|بنمشي|بنرجع|في الطريق)(?: (?:الي|علي|ال|من))*(?: (?:ال|لل|ل)?(?:بيت|بيتي|دوام|شغل|عمل|مكتب|اجتماع|صلاه|غدا|عشا|فطور|نوم|سرير|مسجد|جيم|مطار|مدرسه|جامعه|سوق|قهوه|برا|انام|اصلي|اتغدا|اتعشا|ارتاح))?`,
    String.raw`(?:خذ|خذي|خذو|خذوا) (?:راحتك|راحتكم|وقتك|وقتكم)|(?:علي|براحتك|ب)?(?: ?)(?:راحتك|راحتكم|مهلك|مهلكم)|(?:مو|مب|ما ني|ماني|لست|مانيب) مستعجل(?:ه)?|(?:ما (?:في|فيه|عندي)|بدون|من غير) (?:عجله|استعجال)|(?:متي|وقت) ما (?:قدرت|فضيت|تقدر|تفضي|تبي|تحب)`,
  ].join('|')})(?: (?:الحين|الان|اليوم|بكره|بعدين|جميعا|للجميع|يا \S+|لو سمحت|بعد شوي|شوي|قريب|علي خير|مره))*$`,
);
/** Files by when they were: "the files I opened yesterday", «الملفات المفتوحة من أمس» was offered what ZOOD opens with. */
const FILES_OF_A_TIME = new RegExp(
  String.raw`^(?:(?:show|find|get|bring|list)(?: me| up)* )?(?:(?:the|my|all|those|open|opened|recent) )*${FILES_EN} (?:\S+ ){0,5}?(?:yesterday|last (?:week|month|night|year)|this morning|(?:sun|mon|tues|wednes|thurs|fri|satur)day|ago)$|` +
    String.raw`^(?:(?:وريني|ورني|اعرض|طلع|جيب|هات|افتح)(?: لي)? )?(?:كل )?${FILES_AR} (?:\S+ ){0,4}?(?:امس|البارح|البارحه|الاسبوع (?:الماضي|اللي فات|السابق)|الشهر (?:الماضي|اللي فات)|(?:الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|السبت))$`,
);

/** Whether `words` are said in passing and ask for nothing. */
export function saidInPassing(words: string): boolean {
  if (words.length > 120) return false;
  const said = normalize(words.replace(/['’]/g, ' ')).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // "Off" and "back" by themselves answer something, or ask for it.
  return said.includes(' ') && (PASSING_EN.test(said) || PASSING_AR.test(said));
}

/** A file wanted in another language: «خل الملف بالعربي» turned the whole of ZOOD into Arabic (2027-01-01). */
const FILE_IN_A_LANGUAGE = new RegExp(
  String.raw`^(?:(?:please|can you|could you|i want|i need|i would like) )*(?:(?:make|turn|change|switch|put|get|have|convert|translate|to) )*(?:this|that|the|my|these|a) ?(?:word |pdf )?(?:${FILES_EN}|pdfs?|letter|contract|page|text)(?: to be)? (?:in |to |into )?(?:arabic|english)$|` +
    String.raw`^(?:(?:لو سمحت|ممكن|ابي|ابغي|ابغا|اريد|ودي|احتاج) )*(?:[اتن]?(?:خل|خلي|حول|غير|قلب|سو|سوي|ترجم|طلع) )?(?:لي )?(?:هذا |هذه |هذي )?(?:ال|هال)?(?:ملف|مستند|بي دي اف|pdf|وورد|عقد|عرض|خطاب|رساله|صفحه|نص)(?: (?:يصير|تصير|يكون|تكون|الي|كله))* (?:لل|ل|بال|ب|ال)?(?:لغه )?(?:ال)?(?:عربي|عربيه|انجليزي|انجليزيه|انقليزي)$`,
);

/**
 * Something done to what is on the page: the words, a name or a number put, changed or taken off in the document, or
 * a form filled in. «حط اسم الشركة فوق كل صفحة» opened the name ZOOD calls the person by, «ابي أعدل الكلام في
 * الملف» its voice, and "fill this form with my details" the details themselves (2027-01-01).
 */
const PAPER_EN = String.raw`(?:pages?|files?|pdfs?|documents?|contracts?|forms?|letters?|invoices?|reports?|papers?|tables?|paragraphs?|lines?)`;
const PAPER_AR = String.raw`(?:(?:ال|هال|لل)?(?:صفحه|صفحات|ملف|ملفات|مستند|مستندات|عقد|نموذج|فورم|استماره|طلب|ورقه|اوراق|خطاب|فاتوره|تقرير|جدول|بند|فقره|سطر))`;
const ON_THE_PAPER = new RegExp(
  String.raw`^(?:put|write|type|add|insert|place|change|edit|fix|correct|replace|update|delete|erase|remove|hide|cover|take out|move|swap) (?:\S+ ){1,6}?(?:in|on|at|across|from|of|to|before|after) (?:\S+ ){0,4}?(?<!home )${PAPER_EN}\b|` +
    String.raw`^[اتن]?(?:حط|ضع|ضيف|ضف|اضف|اكتب|كتب|غير|عدل|صلح|صحح|بدل|امسح|مسح|احذف|حذف|شيل|غط|اخف|خف|انقل|نقل|سود|طمس|حجب)(?:ي|وا)? (?:لي )?(?:\S+ ){1,6}?(?:في|علي|فوق|تحت|من|ب|قبل|بعد|باخر|اسفل|اعلي|اخر) (?:\S+ )?${PAPER_AR}(?= |$)`,
);
/** A form filled in, words blacked out, a whole folder gone through: these are never a setting, whatever else is named. */
const PAPER_WORK = new RegExp(
  String.raw`^(?:fill|complete)(?: (?:in|out|up))? (?:\S+ ){0,2}?(?:forms?|application|fields?|it|this)\b|^(?:redact|black out|blank out)\b|\b(?:every|each|all|all the) (?:files?|pdfs?) in (?:the|this|that|my) (?:\S+ )?folder\b|` +
    String.raw`^[اتن]?(?:طمس|حجب|سود|غط)(?:ي|وا)? (?:لي |علي )?(?:ال)?(?:رقم|ارقام|اسم|اسماء|راتب|رواتب|بيانات|معلومات|سطر|كلمه|كلام)(?= |$)|` +
    String.raw`^[اتن]?(?:عبي|عبيلي|عبئ|املا|ملي|كمل|اكمل|تعبئه)(?:ي|ه|ها|وا)? (?:لي )?(?:\S+ )?${PAPER_AR}(?= |$)`,
);

/** ZOOD itself, or what it keeps and makes: «غير أسماء ملفات النتائج», "the pages in the app". */
const ITSELF = /\b(?:app|zood|program|results?|recent|my details)\b|(?:^| )(?:ب|ل)?(?:ال)?(?:برنامج|تطبيق|نتائج|زود|بياناتي)(?= |$)/;

/** Whether `words` ask for something done to what is on the page: a command of ZOOD's may do it, and no setting. */
export function asksOfThePage(words: string): boolean {
  const said = normalize(words).replace(BEFORE, '');
  if (!said || SETTING.test(said) || AT_START.test(said)) return false;
  return PAPER_WORK.test(said) || (!ITSELF.test(said) && (ON_THE_PAPER.test(said) || asksOfAPart(said)));
}

/**
 * Whether what is asked of the page may be one of ZOOD's commands, found by its words. Not where one thing on it is
 * to look or stand otherwise: «كبر العنوان» turned the zoom, and "align the table to the left" opened the contents.
 */
export function aCommandMayDoIt(words: string): boolean {
  const said = normalize(words).replace(BEFORE, '');
  return !asksOfAPart(said) || !(wantsItOtherwise(said) || (!ON_THE_PAPER.test(said) && asksOfAnother(words)));
}

/** Whether `words` ask for something that no setting of ZOOD's does. */
export function asksSomethingElse(words: string): boolean {
  const said = normalize(words).replace(BEFORE, '');
  if (!said || SETTING.test(said) || AT_START.test(said)) return false;
  if (ENGLISH.test(said) || ARABIC.test(said) || MY_FACT.test(said) || FILES_OF_A_TIME.test(said) || FILE_IN_A_LANGUAGE.test(said)) return true;
  return /^(?:remember (?:that|i|i'm|he|she|we|they|his|her)|remind me|wake me|alert me|don ?t forget|don ?t let me forget|make a note|keep in mind)\b|^و?(?:ذكرني|ذكريني|نبهني|نبهيني|صحني|صحيني|قومني|لا تخليني|تذكر|لا تنس|سجل عندك|احفظ)/.test(said) && asksToRemember(said);
}

/**
 * Another program, or a thing of the computer's or the room's that ZOOD has
 * no setting for. "Open a new window in Excel" set how ZOOD opens files,
 * "switch to the English keyboard" changed its language, and «رجّع إعدادات
 * الراوتر» opened Reset all settings (the third judge, 2026-12-31): the rest
 * of the sentence was a setting's own words, and the program named was not
 * looked at. "Convert this to Excel" is a tool's, so "to" is not among the
 * words before a program; nor is "in windows", which is how files open.
 */
const PROGRAM_EN = String.raw`(?:(?:microsoft|ms|google|apple) )?(?:outlook|gmail|e-?mail app|excel|word|power ?point|onenote|teams|slack|skype|webex|chrome|safari|firefox|edge|whatsapp|telegram|signal|snapchat|instagram|facebook|twitter|linkedin|tiktok|youtube|netflix|spotify|maps|photoshop|figma|canva|notion|notepad|calculator|task manager|control panel|the (?:browser|terminal|start menu|taskbar|app store))`;
const OF_ANOTHER_EN = new RegExp(
  [
    // "Set Chrome to open…", "ask Siri to…": another program is the one told.
    String.raw`\b(?:set|tell|ask|let|force) (?:my |the )?(?:${PROGRAM_EN}|siri|alexa|cortana|copilot|chatgpt|gemini|bixby) to\b`,
    // "Make Word open my last documents".
    String.raw`\b(?:make|have|get|let) (?:my |the )?${PROGRAM_EN} (?:re)?(?:open|start|show|use|save|load|close|stop|remember|go|look|be|run|launch|read|print|dark|light)\b`,
    // "Start from the last page" is about the file in front, not about how ZOOD opens.
    String.raw`^(?:start|begin) (?:\S+ ){0,2}(?:first|last|second|next) page\b`,
    // "Open my last tabs when Edge starts": its own start, not ZOOD's.
    String.raw`\b(?:when|once|after|if|whenever|every time) ${PROGRAM_EN} (?:is |gets )?(?:starts?|opens?|opened|started|launch(?:es|ed)?|runs?|running|closes?|closed)\b`,
    String.raw`\b(?:in|inside|on|of|from|for|my|the|open|launch|start|close|quit) (?:my |the |this )?${PROGRAM_EN}\b(?! (?:count|list|by word|files?|documents?|sheets?)\b)`,
    String.raw`\b(?:outlook|gmail|excel|powerpoint|teams|chrome|safari|firefox|whatsapp|telegram|youtube|router|modem|wi-?fi|bluetooth) (?:settings?|preferences|options|app|window|tab)s?\b`,
    String.raw`\b(?:english|arabic|french|urdu|other|on-?screen) keyboard\b|\bkeyboard (?:language|layout|input|to (?:english|arabic))\b|\bkeyboard(?:'s)? (?:light|backlight)\b`,
    String.raw`\b(?:the|my|our|on|off) (?:router|modem|wi-?fi|bluetooth|hotspot|music|song|radio|tv|television|lights|air ?con(?:ditioner)?|ac|car|alarm|wallpaper|taskbar|screensaver|ringtone|volume of the (?:music|song|video)|airplane mode)\b|\b(?:desktop|screen|phone|computer|mac|pc) (?:wallpaper|background)\b|^(?:play|pause|stop|skip) (?:the |some |this )?(?:music|song|radio|video)\b|\bwi-?fi\b|\bbluetooth\b`,
    String.raw`\b(?:switch|change|set|turn|update|restart|shut down) windows\b(?! (?:mode|or tabs)\b)|\b(?:two|2|both) windows\b|\bdesktop icons?\b|\b(?:my|the|this) (?:iphone|ipad|phone|android|laptop|watch)\b(?! (?:as|is|has|gets|keeps)\b)`,
    // Windows itself, and the computer or the phone as a whole: "turn off windows updates", "make my computer dark".
    String.raw`\bwindows (?:updates?|animations?|security|defender|firewall|password|account|notifications?|language|theme|sounds?|search|explorer|licen[cs]e|key|store|10|11)\b|(?<!\b(?:files?|documents?|pdfs?|tabs?|pages?|open|separate)\b.*)\b(?:in|on|for) windows$`,
    String.raw`\b(?:put|make|set|turn|switch|keep|restart|lock|unlock|clean|speed up|slow down|shut|mute|reset|restore|update|connect) (?:off |on |down )?(?:my|the|this) (?:computer|pc|mac|macbook|desktop|phone|mobile|tablet)\b`,
    String.raw`\blanguage (?:of|for|on|in) (?:my|the|this) keyboard\b|\b(?:brightness|resolution) of (?:my|the|this) (?:screen|monitor|display)\b|\bscreen brightness\b|\bhidden files\b|\b(?:record|share|capture) (?:my|the|this) screen\b|\b(?:other|second|next) (?:monitor|screen|display)\b|\b(?:projector|headset volume)\b|\b(?:table|picture|image|photo|title|heading|paragraph|logo|column|row|cell|chart) (?:in|on|of|from) (?:this|the|my|that)\b|\b(?:mouse|headphones?|speakers?|webcam|usb|voice ?mail)\b|\bmy keyboard\b(?! shortcuts?)`,
    String.raw`\bmy status\b|\bin (?:this|my|the|that) (?:word|excel|powerpoint|google) (?:file|document|doc|sheet|slide)\b|\b(?:in|of|inside) (?:this|the|my) (?:\S+ )?(?:e-?mail|message|letter|chat|browser|website|video)\b`,
  ].join('|'),
);
const PROGRAM_AR = String.raw`(?:اوتلوك|جيميل|اكسل|وورد|بوربوينت|باوربوينت|تيمز|كروم|سفاري|فايرفوكس|ايدج|واتساب|واتس اب|واتس|تليجرام|تلقرام|سناب|سناب شات|انستقرام|انستا|تويتر|فيسبوك|لينكدان|يوتيوب|نتفلكس|قوقل|خرايط|خرائط|متصفح)`;
const THING_AR = String.raw`(?:كيبورد|راوتر|مودم|واي فاي|وايفاي|بلوتوث|موسيقي|اغنيه|راديو|تلفزيون|مكيف|انوار|سياره|منبه|نغمه)`;
const OF_ANOTHER_AR = new RegExp(
  [
    String.raw`(?:^| )(?:خل|خلي|قل ل|قول ل|قولي ل|اسال|اسالي) ?(?:ال)?(?:${PROGRAM_AR}|سيري|اليكسا|كوبايلت|شات جي بي تي) [يت][ء-ي]{2,}(?= |$)`,
    String.raw`^(?:ابدا|ابدي) (?:\S+ )?(?:ب|من )?(?:اول|اخر|ثاني) صفحه(?= |$)`,
    String.raw`(?:^| )(?:لما|اذا|وقت ما|كل ما|بعد ما|عند) \S+ (?:ال)?${PROGRAM_AR}(?= |$)`,
    String.raw`(?:^| )(?:في|ب|من|علي|حق|حقت|مال|داخل|تطبيق|برنامج|افتح|شغل|سكر|اقفل|قفل) ?(?:ال)?${PROGRAM_AR}(?= |$)`,
    // «البوربوينت» with its article is the program; «حوله وورد» is ZOOD's own tool.
    String.raw`(?:^| )(?:بال|ال)${PROGRAM_AR}(?= |$)`,
    String.raw`(?:^| )(?:و|ب|ل|لل|بال|ال)?${THING_AR}(?= |$)`,
    String.raw`(?:^| )لغه (?:ال)?(?:لوحه (?:ال)?مفاتيح|كتابه بالكيبورد)|(?:^| )(?:حول|غير|بدل)(?: ال| )لوحه (?:ال)?مفاتيح (?:ل|لل|الي)\S`,
    String.raw`(?:^| )خلفيه (?:ال)?(?:جهاز|كمبيوتر|لابتوب|جوال|سطح المكتب|شاشه)(?= |$)|(?:^| )(?:لغه|اعدادات|صوت|شاشه|خط|ثيم) (?:ال)?(?:جوال|جوالي|ايفون|ايباد|لابتوب)(?= |$)`,
    // «خل الجوال ليلي», «خل الكمبيوتر داكن»: the phone or the computer itself. As a remote it is ZOOD's.
    String.raw`(?:^| )(?:خل|خلي|حول|حط|شغل|طف|طفي|اطفي|قفل|اقفل|سرع|نظف|حدث|اشحن|صفر)(?: ال| )(?:جوال|جوالي|موبايل|تلفون|هاتف|ايفون|ايباد|تابلت|كمبيوتر|كمبيوتري|لابتوب|لابتوبي|ماك)(?= |$)(?!.*(?:ريموت|تحكم))`,
    String.raw`(?:^| )(?:خفف|ارفع|زيد|زود|نقص|قلل|قوي|نزل|غير|عدل) (?:ال)?(?:اضاءه|سطوع|نور|دقه) (?:ال)?(?:شاشه|جهاز|كمبيوتر)(?= |$)|(?:^| )(?:ال)?ماوس(?= |$)|(?:^| )(?:سجل|صور|شارك) (?:ال)?شاشه(?= |$)|(?:^| )(?:ال)?شاشه (?:ال)?(?:ثانيه|تانيه|اخرى|اخري)(?= |$)|(?:^| )(?:ال|لل)?ويندوز(?= |$)`,
    // In a PDF editor «النموذج» is the form in front, and only in its settings a model: «امسح النموذج» empties the form.
    String.raw`^(?:امسح|فضي|فرغ|نظف|احذف|عب|عبي|املا|اطبع|احفظ|ارسل) (?:ال|هال|هذا ال)?نموذج$`,
    String.raw`(?:^| )(?:ال)?بريد (?:ال)?صوتي(?= |$)`,
    String.raw`(?:^| )(?:في|من|داخل) (?:هذا |هذه |هذي )?(?:ال)?(?:ايميل|رساله|بريد|محادثه|فيديو)(?= |$)`,
  ].join('|'),
);
/** "Reset it", «رجعه»: what "it" is was not said, and it is never all of the settings. */
const WHICH = /^(?:reset|restore|clear|delete|erase|wipe|remove|undo) (?:it|this|that|them|these|those)$|^(?:رجعه|رجعها|امسحه|امسحها|احذفه|احذفها|صفره|صفرها|شيله|شيلها)$/;
/** A question no word at its start gives away: «من كتب…», and one asked at the end, «صوتي تعبان وش أشرب». */
const ASKED_AR = /^(?:من|مين) (?!(?:اليوم|الحين|الان|بكره|بعد|قبل|هنا|غير|دون|فضلك|وين|اين|فين|خلال|ال))[ء-ي]{3,}(?= )| (?:وش|ايش|شو) (?:ا|ن)[ء-ي]{2,5}$/;

/**
 * Whether `words` are about another program or the computer itself, and not
 * about ZOOD's settings: one is named, or a word is among them that none of
 * ZOOD's settings and commands has (`vocabulary.ts`).
 */
export function asksOfAnother(words: string): boolean {
  // Longer than this is a text to work on, not a request for a setting.
  if (words.length > 500) return true;
  const said = normalize(withoutReason(words)).replace(BEFORE, '');
  if (!said || /\bzood\b|زود/.test(said)) return false;
  // "Light theme please, the projector washes it out": the setting is asked for whole before the comma, and what follows is why.
  const [head = '', why = ''] = words.split(/\s*[,،;؛.]\s+/, 2);
  if (why && acts(why) === 0 && !/^(?:in|on|for|from|at|inside|of|when|but|and|في|ب|علي|على|من|حق|لما|بس)(?:\s|$)/i.test(why.trim()) && settingFirst(head)) return namesAnother(normalize(head).replace(BEFORE, ''));
  if (WHICH.test(said) || ASKED_AR.test(said) || strangeWords(said).length > 0) return true;
  return [said, normalize(withoutWhy(words)).replace(BEFORE, '')].some(namesAnother);
}

/** Whether another program or a thing of the computer's is named in `said`, as compared; an unknown word alone says nothing here. */
export function namesAnother(said: string): boolean {
  return OF_ANOTHER_EN.test(said) || OF_ANOTHER_AR.test(said);
}
