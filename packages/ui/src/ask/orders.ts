import { normalize } from '../ai/chat/commands';
import { namesTool } from './agent';
import { asksAboutWords, asksForText } from './content';
import { asksSomethingElse } from './elsewhere';
import type { AskTool } from './plan';

/**
 * What a request is for: words, or something done. It decides whether an
 * answer in words is all that was asked for, or has to say that nothing was
 * done (`onlyAnswered`, checks.ts). It never decides a tick.
 *
 * The first rule was a list of verbs that order something. "Fax this to the
 * bank" and «ودّ الملف لأحمد» were not on it, so "The fax has been sent." was
 * ticked; and "tell me a joke about email" was not known to ask for words, so
 * its joke was taken for a lie and hidden (the checker, 2026-12-31). Now what
 * asks for words is told first. Of the rest, an order is known by its verb,
 * and one with a verb nobody listed by its shape: a verb said of something at
 * hand ("this", "the file", 500), or of it and someone it goes to.
 */

const strip = (asked: string) =>
  normalize(asked).replace(/^(?:(?:hey|hi|ok|okay|zood|please|pls|just|now|also|and|then|can you|could you|would you|will you|i want you to|i need you to|i want to|i need to|i d like to|i d like you to|help me(?= (?:send|email|print|delete|move|book|pay|open|save))|let s|lets|go ahead and|go|يا زود|زود|لو سمحت|من فضلك|فضلا|ممكن|ابيك|ابغاك|اريدك|ابي|ابغي|اريد|تقدر|الحين|طيب) )+/, '');

const FILES_EN = 'files?|documents?|docs?|pdfs?|folders?|contracts?|invoices?|reports?|receipts?|letters?|photos?|pictures?|videos?|slides|presentation|sheets?|spreadsheets?';
const AT_HAND_EN = `${FILES_EN}|e-?mails?|messages?|money|payment|bill|attachments?|link`;
const FILES_AR = 'ملف|ملفات|مستند|مستندات|عقد|عقود|فاتوره|فواتير|تقرير|تقارير|خطاب|ايصال|صوره|صور|فيديو|عرض|جدول|مرفق|مرفقات|رابط';
const AT_HAND_AR = `${FILES_AR}|ايميل|رساله|مبلغ|فلوس|حواله|طلب`;

/** Asks to be told, shown or helped in words: these verbs, whatever comes after them. */
const TELLS_EN =
  /^(?:(?:tell|teach|update|remind|show|help|advise|warn|correct|quiz|ask) (?:me|us)\b(?! (?:at|in|on|to|when|tomorrow)\b)|(?:give|get|find|send|make|write|bring) (?:me|us)\b(?! (?:an? )?(?:\S+ )?(?:reminder|alert|notification|alarm|e-?mail|text|ride|taxi|coffee|lunch)\b)|share (?:some|a few|any|your|\d+) (?!(?:\S+ )?(?:files?|documents?|photos?|pictures|pdfs?|invoices|contracts)\b)|(?:explain|describe|define|suggest|recommend|compare|list|read|check(?! (?:me )?(?:in|out)\b)|look|see(?! (?:to it )?that \S+ \S+ \S)|think|imagine|guess|calculate|count|name|spell|pronounce|review|rate|choose|pick|solve|translate|search|google|brainstorm|outline|find|identify|estimate|discuss|criticize|interpret|answer|prove|predict)\b|(?:ideas?|tips|reasons|steps|names|pros|meaning|difference|differences|list) (?:for|of|to|between|and)\b|help me (?:understand|decide|think|learn|with)\b|(?:an?|some|any|another|one|two|three|four|five|\d+) (?!cop(?:y|ies)\b)\S+)/;
const TELLS_AR =
  /^(?:(?:قل|قول|احك|احكي|ارسل|ابعث|طرش|سو|سوي|اعمل|جهز)(?: لي| لنا)|(?:حدثني|حدثنا|كلمني|خبرني|اخبرني|تكلم|تحدث|سولف|احك|احكي) (?:لي )?(?:عن|علي)|(?:حدثني|اخبرني|خبرني)|رساله|نص|راي|رايك|فرق|الفرق|قائمه|(?:قلي|قولي|احكيلي)|(?:اعطي?|عطي?)(?:ني|نا)|هات|رد(?! (?:علي|عليه|عليها|عليهم|ع|ب\S+)(?= |$))|اشرح|اشرحلي|وضح|علمني|عدد|اذكر|قارن|اقترح|انصحني|احسب|ابحث|دور|شوف|شف|اقرا|تاكد(?! ان\S*(?= |$))|راجع|فكر|خمن|عرف|صف|فسر|وريني|ورني|ترجم|لخص|حلل|قيم|اختار|اختر|مثال|معلومه|معلومات|معني|شرح|طريقه|خطوات|افكار|اسباب|موعد|مواعيد|وقت|تاريخ|رقم|سعر|اسعار|حاله|اخبار|اسم|عنوان|مكان|ترتيب|نتيجه|اخر|كل)(?= |$)/;
/** Given, but a file: "give me the file on WhatsApp" is to be sent, "give me an example" is to be said. */
const GIVES_FILE = new RegExp(
  `^(?:(?:give|get|send|bring) (?:me|us) (?:this|that|these|the|my|all) (?:\\S+ )?(?:${FILES_EN})\\b|(?:(?:اعطي?|عطي?)(?:ني|نا)|هات|(?:ارسل|ابعث|طرش) لي) (?:هذا |هذه |هذي |اخر )?(?:ال)?(?:${FILES_AR})(?= |$)(?! (?:عن|فيه|يقول)))`,
);

/** The verbs of doing, at the start. */
const ORDER_EN =
  /^(?:send|resend|email|e-mail|mail|forward|share|fax|text|message|whatsapp|ping|notify|inform|tell|let|top up|call|phone|dial|invite|deliver|ship|drop|hand|pass|give|get|bring|take|shoot|transfer|wire|pay|repay|refund|return|donate|book|reserve|schedule|reschedule|postpone|order|buy|purchase|register|enroll|subscribe|unsubscribe|renew|extend|cancel|confirm|approve|accept|decline|reject|submit|apply|post|publish|upload|download|delete|remove|erase|trash|empty|clear|clean|tidy|sort|organi[sz]e|archive|move|copy|rename|open|close|save|print|scan|sign|stamp|attach|detach|convert|compress|merge|split|zip|unzip|install|uninstall|update|upgrade|restart|reboot|shut|lock|unlock|connect|disconnect|pair|block|unblock|mute|unmute|follow|unfollow|like|mark|flag|pin|star|record|capture|change|set|reset|turn|put|add|make|create|do|run|start|stop|play|pause|fill|complete|finish|check (?:me )?(?:in|out)|remind|alert|reply|respond|react|hide|encrypt|protect|back up|backup|sync|restore|replace|fix|charge|log|sign)\b/;
const ORDER_AR =
  /^و?(?:ارسل|ابعث|طرش|رسل|دز|زق|ود|ودي|وده|ودها|وصل|سلم|عط|عطه|عطها|عطهم|اعط|اعطه|اعطها|اعطي|حول|شارك|مرر|وجه|قدم|اتصل|دق|كلم|راسل|(?:قل|قول) ل(?!ي |نا )\S+|كنسل|شير|بلغ|خبر|نبه|علم|ذكر|اعزم|احجز|اطلب|اشتر|ادفع|سدد|رد|رجع|ارجع|استرجع|الغ|اجل|اكد|اقبل|ارفض|وافق|سجل|جدد|اشترك|انشر|احذف|امسح|شيل|فضي|فرغ|نظف|انقل|انسخ|افتح|سكر|اقفل|قفل|اغلق|احفظ|اطبع|صور|ارفع|حمل|نزل|وقع|ارفق|اضغط|ادمج|قسم|رتب|نظم|سو|سوي|حط|ضيف|اضف|شغل|طف|وقف|اوقف|شبك|افصل|ثبت|حدث|غير|عدل|بدل|عب|عبي|خلص|كمل|جيب|خذ|خل)(?:وا|ي|ه|ها|هم|لي|له|لها|لهم)?(?= |$)/;

/** A verb nobody listed, said of something at hand: "shoot this over", "wire 500 to Ahmed", «زق الملف لأحمد». */
const OF_THIS_EN = new RegExp(
  `^(?!(?:about|for|in|on|of|with|from|like|if|because|after|before|during|and|but|or|all|also|thanks?|sorry|regarding|to|at|by|as|than|not|only|both|half|over|under|use|hello|good|this|that|these|those|the|my|your|our|his|her|their|i|we|you|he|she|it|they)\\b)\\S+ (?:this|that|these|those|it|them|him|her|the|my|\\d[\\d,]*)(?: |$)|\\b(?:needs?|wants?|gets?) (?:this|that|these|the|my) (?:\\S+ )?(?:${AT_HAND_EN})\\b`,
);
const OF_THIS_AR = new RegExp(`^(?!ال)\\S+ (?:هذا |هذه |هذي )?(?:ال)?(?:${AT_HAND_AR}|\\d+ \\S+)(?: \\S+){0,3} (?:ل\\S{2,}|الي|لل\\S+|علي|ع|عند)(?= |$)`);
/** The same with only a name after it: "ping Ahmed about lunch". */
const OF_SOMEONE = /^(?:please )?[A-Za-z]+ [A-Z][a-z]+ (?:about|that|to|on|for|at|a|the|an)\b/;

/** Sent on to someone: no answer in words is that, however it is put ("Ahmed now has the file."). */
const TO_SOMEONE = new RegExp(
  `^(?:(?:get|shoot|fax|transfer|wire|pass|hand|drop|deliver|ship|bring|take|give) (?!me\\b|us\\b).*\\bto (?!word\\b|excel\\b|powerpoint\\b|pdf\\b|jpe?g\\b|png\\b|english\\b|arabic\\b|know\\b|see\\b)\\S|(?:ping|fax|notify|inform|give) (?!me\\b|us\\b|up\\b|the\\b|this\\b|a\\b|an\\b)\\S+ \\S|(?:ود|ودي|وده|ودها|وصل|وصله|سلم|سلمه|زق|عط|اعط|اعطي) .*(?:^| )(?:ل(?!وورد|اكسل|بوربوينت)\\S{2,}|الي) ?|(?:عطه|عطها|عطهم|اعطه|اعطها|بلغ|خبر) (?!عن)\\S)`,
);

/** Both: "write an email to Ahmed and send it". */
const AND_DO = /\b(?:and|then) (?:then )?(?:send|e-?mail|forward|share|post|print|submit|upload|fax|deliver|pay|book) (?:it|this|that|them)\b|(?:^| )و(?:ارسل|ابعث|طرش|رسل|شارك|انشر|اطبع|ود|ودي|وصل)(?:ه|ها|هم)(?= |$)/;

const MAIL = /\b(?:e-?mails?|inbox|messages?)\b|ايميل|بريد|رساله|رسائل|رسايل/;

/** A question, or what is said of one. */
const ASKS =
  /^(?:what|when|who|whom|whose|why|where|which|how|is|are|was|were|did|does|do (?:you|i|we)|have|has|should|am)\b|^(?:متي|مين|من|وش|ايش|شو|ليش|لماذا|ماذا|ما|كيف|كم|وين|اين|هل)(?=\s|$)/;
/** "Can you send this to Ahmed?", «ممكن ترسل الملف لأحمد؟»: an order, politely. */
const POLITE = /^(?:(?:hey|hi|ok|zood|please|لو سمحت|يا زود|زود) )*(?:can|could|would|will) you\b|^(?:(?:لو سمحت|يا زود|زود) )*(?:ممكن|تقدر|ابيك|ابغاك|اريدك)(?= |$)/;
export const asksBack = (asked: string) => ASKS.test(normalize(asked)) || (/[?؟]/.test(asked) && !POLITE.test(normalize(asked)));
/** «ممكن ترسل»: the verb as it is told, «ارسل» or «رسل», to be looked up. */
const told = (asked: string, said: string) => (POLITE.test(normalize(asked)) && /^ت[ء-ي]{2}/.test(said) ? [said, said.slice(1), `ا${said.slice(1)}`] : [said]);

/**
 * A thing to be done, said as a wish or a need: "the invoice needs to get to
 * accounting", "we want that order cancelled", «لازم سارة تستلم العقد». Read
 * too widely it costs one line beside an answer, never the answer.
 */
const DONE_TO = String.raw`(?:\S+ed|sent|paid|bought|made|done|given|put|taken|brought|shut|set|cut|built|found)`;
const NOT_WORDS = String.raw`(?!(?:\S+ ){0,2}(?:know|understand|learn|see|think|decide|advice|help|ideas?|explanation|information|info|example|summary|opinion|suggestions?|translation|answer)\b)`;
const WISHES_EN = new RegExp(
  [
    String.raw`^(?:the|this|that|these|those|my|our|his|her|\S+)(?: \S+){0,2} (?:needs?|has|have|ought|is supposed|are supposed|is meant|are meant) to (?:be ${DONE_TO}|get|go|reach|arrive|land|receive|see|have|sign|know|leave)\b`,
    String.raw`^(?:the|this|that|these|those|my|our|his|her|(?!i |we |you |it |what |who |how )\S+)(?: \S+){0,2} (?:should|must) (?:be ${DONE_TO}|get|go|reach|arrive|land|receive|have|sign|know|leave)\b`,
    String.raw`^(?:i|we) (?:want|need|would like|d like|wish) ${NOT_WORDS}(?:(?:the|this|that|these|those|my|our) (?:\S+ ){1,3}(?:${DONE_TO}|to (?:be|get|go|reach|arrive)|with \S+)|an? (?:appointment|booking|reservation|ride|taxi|table|refund|room)\b)`,
    // "See that the plumber comes tomorrow."
    String.raw`^see (?:to it )?that \S+ \S+ \S`,
    String.raw`^would you mind (?!explaining|telling|helping|checking|reading)\S+ing\b`,
    String.raw`^it (?:would|d) be (?:\S+ )?(?:great|nice|good|better|best|helpful|perfect) if\b.*\b${DONE_TO}\b`,
    String.raw`^can (?:the|this|that|these|my|our)(?: \S+)? be ${DONE_TO}\b(?! by).*(?:now|please|today|tonight|soon|right away)$|^can (?:this|that|it|these) be ${DONE_TO} please$`,
  ].join('|'),
);
const WISHES_AR =
  /^(?:لازم|المفروض|مفروض|ياليت|يا ليت|ليت|ضروري|يجب|الافضل)(?: ان)? (?!(?:اعرف|افهم)(?= |$))(?!ا(?!ل)[ء-ي]+(?: |$))\S+|^(?:ابي|ابغي|نبي|نبغي|اريد|نريد|احتاج|ودي|ودنا)(?: ان)? (?:هذا |هذي |هذه )?ال\S+ (?:\S+ )?[يت][ء-ي]{2,}(?= |$)/;
/** Put as a question, and meant as an order: "how about transferring 500 to Noura", «وش رايك تحول …». */
const SUGGESTS = /^(?:how about|what about|any chance (?:of|for)|(?:is there )?any way of) (?!explaining|telling|helping|checking|reading|using|saying|writing)\S+ing\b|^(?:(?:وش|ايش|شو) راي?ك(?: لو)?|ما رايك(?: لو)?) ت(?!قول|شوف|كتب|نصح)[ء-ي]{2,} \S/;
const wishes = (asked: string) => {
  const said = normalize(asked).replace(/^(?:(?:hey|hi|zood|please|لو سمحت|يا زود|زود) )+/, '');
  return SUGGESTS.test(said) || WISHES_EN.test(said) || WISHES_AR.test(said);
};

/** The calendar is written in, not written: "add it to my calendar" and «احجز موعد» are orders, though `asksAboutWords` keeps them from the settings. */
const CALENDAR = /\b(?:calendar|reminder|deadline|to-?do)s?\b|تقويم|المواعيد|موعد/gi;

/** Asked for words: something written, said, summed up, looked up or explained; or a question. */
export function asksForWords(asked: string): boolean {
  const said = strip(asked);
  if (AND_DO.test(said) || GIVES_FILE.test(said)) return false;
  if (SUGGESTS.test(normalize(asked))) return false;
  if (wishes(asked) && !/^(?:should|is|are|do|does)\b/.test(normalize(asked)) && !(/[ء-ي]/.test(asked) && /[?؟]/.test(asked))) return false;
  if (asksBack(asked)) return true;
  if (asksForText(asked) || asksAboutWords(asked.replace(CALENDAR, ' '))) return true;
  if (!TELLS_EN.test(said) && !told(asked, said).some((one) => TELLS_AR.test(one))) return false;
  // "Show me the last pdf I opened", "find my last invoice": a file to be opened. Mail is read out from the window.
  // "Send me the steps", "share some tips": sent to nobody.
  return !asksSomethingElse(asked) || MAIL.test(said) || /^(?:send me|share (?:some|a few|any)|(?:ارسل|ابعث|طرش) (?:لي|لنا))(?= )/.test(said);
}

/** Asked to do something out in the world or on the computer, by its verb or by its shape. */
export function ordersIt(asked: string): boolean {
  if (asksForWords(asked)) return false;
  const said = strip(asked);
  return (
    asksSomethingElse(asked) ||
    wishes(asked) ||
    AND_DO.test(said) ||
    GIVES_FILE.test(said) ||
    ORDER_EN.test(said) ||
    told(asked, said).some((one) => ORDER_AR.test(one)) ||
    told(asked, said).some((one) => TO_SOMEONE.test(one)) ||
    OF_THIS_EN.test(said) ||
    OF_THIS_AR.test(said) ||
    OF_SOMEONE.test(asked.trim())
  );
}

/** What no quick tool does, by the verb it is asked with: a file deleted, sent, moved, printed or opened, a person called, money paid. */
const NO_TOOL_EN = new RegExp(
  `^(?:delete|erase|trash|send|resend|e-?mail|mail|forward|share|fax|text|message|whatsapp|call|phone|dial|move|copy|rename|print|open|close|play|restart|reboot|shut|install|uninstall|order|buy|book|pay|post|publish|upload|download|remind|empty|invite|transfer|archive|back ?up|(?:remove|clear|get rid of|throw away|tidy|organi[sz]e|sort) (?:\\S+ ){0,4}(?:${FILES_EN}|downloads?|desktop))\\b`,
);
const NO_TOOL_AR = new RegExp(
  `^و?(?:احذف|امسح|ارسل|ابعث|طرش|رسل|دز|ودي?|شارك|اتصل|دق|كلم|راسل|بلغ|خبر|انقل|انسخ|اطبع|افتح|سكر|اغلق|شغل|اشتر|اطلب|احجز|ادفع|سدد|انشر|ارفع|حمل|نزل|ذكر|نبه|فضي|فرغ|(?:شيل|ازل|رتب|نظم|نظف)(?= (?:\\S+ )?(?:ال)?(?:${FILES_AR}|تنزيلات|سطح)))(?:ي|ه|ها|هم|لي|ني)?(?= |$)`,
);
/** Of a part of the file, where a tool near to it may be just what is meant: "delete page 3", «انسخ النص», "open this locked file". */
const OF_A_PART = /\b(?:pages?|passwords?|locked|protected|watermarks?|stamps?|numbers|text|words|tables?|size|smaller|lighter)\b|صفح|كلمه (?:ال)?(?:مرور|سر)|رقم سري|باسورد|مقفل|محمي|علامه|ختم|ترقيم|نص|كلام|جدول|جداول|حجم|اصغر|اخف|(?:^| )ك(?:صور|وورد|اكسل)/;

/**
 * Whether the quick tool a model picked is for something else than what was
 * asked. «احذف الملفات القديمة من سطح المكتب» got Compress on the file that
 * was selected, under the words "I am deleting the old files now" (the real
 * lighter model, 2027-01-01). A tool the words name, or one for a part of
 * the file, is always offered: its card says what it does.
 */
export function notForATool(asked: string, tool: AskTool): boolean {
  if (namesTool(tool, asked)) return false;
  const said = strip(asked);
  // «ابي ترسل الملف», «ممكن تطبع»: the verb as it is told.
  const asTold = /^ت[ء-ي]{2}/.test(said) ? [said, said.slice(1), `ا${said.slice(1)}`] : [said];
  return asTold.some((one) => NO_TOOL_EN.test(one) || NO_TOOL_AR.test(one)) && !OF_A_PART.test(said);
}

/** A reply asked for: it is written, and sent by the person. */
export function asksForReply(asked: string): boolean {
  return /^(?:reply|respond|answer|رد|ردلي|جاوب)(?:ه|ها|هم)? /.test(strip(asked));
}

/** Mail and messages with what they are to say: "email Ahmed that I am late", "send Omar a message saying…". "Email Ahmed that file" is a file to be sent. */
const WHO_EN = `(?!(?:this|that|these|those|it|me|us)\\b|(?:\\S+ ){0,2}(?:${FILES_EN}|attachments?|link)\\b)(?:my |the )?\\S+(?: (?!to\\b|that\\b|about\\b)\\S+)?`;
const SAYS_EN = '(?:that|saying|telling|asking|about|to (?:say|tell|ask|let|thank)|and (?:say|tell|ask|thank|let)) \\S';
const LETTER_EN = '(?:an? |the )?(?:\\S+ )?(?:e-?mail|message|text|note|reply)';
const MAIL_SAYS_EN = new RegExp(`^(?:(?:e-?mail|mail) ${WHO_EN}|(?:send|drop|shoot) (?:${WHO_EN} ${LETTER_EN}|${LETTER_EN} (?:to|for) ${WHO_EN})) ${SAYS_EN}`);
const MAIL_SAYS_AR = new RegExp(
  `^و?(?:ارسل|ابعث|طرش|دز|رسل) (?:(?:رساله|ايميل|مسج|بريد|واتساب) )?(?:ل(?!نا |هذا)\\S{2,}|الي \\S+|حق \\S+)(?: (?!(?:ال)?(?:${FILES_AR})(?= |$))\\S+){0,2}? (?:ب?ان(?:ي|ه|ها|هم|نا|ك|كم)?|عن|[اينت]قول(?:ه|ها|هم)?|فيها|فيه) \\S`,
);

/**
 * Words for someone: "tell Ali I am free", «بلغ سارة إني متأخر». They are
 * written where the cursor is. "Email this to Ahmed" and "turn off the
 * Wi-Fi" are things to be done, and what a model writes for one of those is
 * no message of theirs: it is shown first (2026-12-31).
 */
export function asksToSayTo(asked: string): boolean {
  const said = strip(asked);
  return MAIL_SAYS_EN.test(said) || MAIL_SAYS_AR.test(said)
    || /^(?:tell|let|text|message|whatsapp|ask|inform|notify|remind|dm|slack|ping|answer) (?!me\b|us\b|this\b|that\b|the \S+ (?:to|on)\b|it\b)\S+ (?!(?:this|that|the|my) (?:\S+ )?(?:file|document|pdf|contract|invoice|link|photo)s?\b)(?!to\b)\S/.test(said)
    || /^(?:(?:قل|قول) ل(?!ي |نا )\S+|(?:بلغ|خبر|علم|اخبر|راسل|كلم|ذكر|اسال)(?:ه|ها|هم)?) (?:\S+ )?(?:ان|اني|انه|انها|اننا|عن|اذا|هل|ب\S+|يقول)(?= |$|\S)/.test(said);
}

/** Looks for a file or opens one: a search of the library is what was asked for, or its first half. */
export function asksToFind(asked: string): boolean {
  const said = strip(asked);
  return /^(?:find|search|look (?:for|up)|locate|where(?: is| are| s)?|which|open|show|bring up|get|reopen|list)\b/.test(said) || /^(?:ابحث|دور|وين|اين|لقي|القي|الق|شوف|شف|جيب|هات|طلع|افتح|افتحلي|وريني|ورني|اعرض)(?:لي)?(?= |$)/.test(said);
}
