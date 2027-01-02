import { normalize } from '../ai/chat/commands';

/**
 * One thing on the page: its title, a paragraph, a word, the client's name,
 * the signature. What is asked of it, a colour, a size, another language,
 * another place, is asked of it and not of ZOOD: «خل العنوان أسود» made the
 * whole app dark and «خل العنوان بالإنجليزي» made it English, each at once
 * and with a tick (the computer extra judge, 2027-01-01), because the thing
 * named is a word no setting has, and only the colour was listened to. A
 * thing of the page that is missing belongs in these two lists, which is
 * one word, and not a sentence in a rule.
 */
const PART_EN = String.raw`(?:(?:sub)?titles?|(?:sub)?headings?|headlines?|headers?|footers?|footnotes?|paragraphs?|tables?|rows?|columns?|cells?|(?:text |tick |check ?)box(?:es)?|check ?marks?|ticks?|fields?|signatures?|initials|stamps?|seals?|logos?|letterheads?|word(?! (?:files?|documents?|docs?|lists?|counts?)\b)|sentences?|phrases?|lines?|margins?|borders?|page (?:numbers?|backgrounds?|borders?|titles?)|background of the page|pictures?|images?|photos?|charts?|graphs?|drawings?|shapes?|arrows?|captions?|clauses?|bullets?|notes?|comments?|annotations?|watermarks?|dates?|amounts?|totals?|subtotals?|prices?|sums?|salary|salaries|percentages?|phone numbers?|digits|numbers?(?! of\b)|spacing|spaces|(?:\S+ s|client|customer|company|employee|supplier|vendor|tenant|owner|manager|sender|receiver|patient|student|person|his|her|their) (?:full |first |last |old )?names?|names? of the (?!app|files?|results?)\S+)`;
const PART_AR =
  '(?:عنوان|عناوين|ترويسه|تذييل|فقره|فقرات|جدول|جداول|صف|صفوف|عمود|اعمده|خليه|خلايا|خانه|خانات|حقل|حقول|مربع|توقيع|تواقيع|ختم|اختام|شعار|لوقو|لوجو|كلمه(?! (?:ال)?(?:سر|مرور))|كلمات(?! (?:ال)?(?:سر|مرور))|جمله|جمل|سطر|سطور|اسطر|هامش|هوامش|حاشيه|صوره|صور|رسم|رسمه|رسمات|مخطط|بند|بنود|ماده|ملاحظه|ملاحظات|تعليق|تعليقات|نقطه|نقاط|سهم|اطار|علامه|تاريخ|تواريخ|مبلغ|مبالغ|اجمالي|مجموع|سعر|اسعار|راتب|رواتب|نسبه|بصمه|ارقام|رقم|مسافات|امضاء|امضا)';
/** A part that is one by what follows: «خلفية الصفحة», «رقم الصفحة», «اسم العميل», «شعار الشركة». */
const JOINED_AR = `(?:(?:خلفيه|ارضيه|تذييل|ترويسه|عنوان|رقم|ارقام|راس|ذيل|اسفل|اعلي|حدود|اطار|لون|هامش|هوامش) (?:ال|هال)?(?:صفحه|صفحات|ورقه|اوراق)|(?:اسم|اسامي|اسماء|توقيع|شعار|ختم|تاريخ|رقم|عنوان|صوره|راتب|مبلغ|سطر|جدول|بند) (?:ال|هال)(?!تطبيق|برنامج|نتائج|ملفات|ايقونات|حلقه)\\S+|(?:اول|ثاني|ثالث|اخر) ${PART_AR})`;

const COLOUR_EN = 'red|blue|green|black|white|gr[ae]y|yellow|orange|purple|violet|pink|brown|gold|golden|silver|navy|teal|beige|cyan|maroon|dark|darker|light|lighter';
const COLOUR_AR = '(?:احمر|حمرا|حمراء|ازرق|زرقا|زرقاء|اخضر|خضرا|خضراء|اسود|سودا|سوداء|ابيض|بيضا|بيضاء|اصفر|صفرا|صفراء|رمادي|رماديه|رصاصي|برتقالي|بنفسجي|وردي|زهري|بني|ذهبي|فضي|كحلي|عنابي|سماوي|غامق|غامقه|فاتح|فاتحه|داكن|داكنه)';

const DO_EN = '(?:make|change|put|turn|set|get|have|keep|colou?r|paint|enlarge|shrink|increase|decrease|reduce|raise|lower|grow|resize|hide|cover|remove|move|shift|drag|align|cent(?:er|re)|bold|underline|italici[sz]e|rename|replace|swap|translate|write|type|rewrite|fix|edit|adjust|switch|convert|lighten|darken|highlight|rotate|flip|format|style)';
const OF_IT_EN = String.raw`(?:(?:colou?r|font|size|font size|language|style|place|position|width|height|background|look|text|spelling) (?:of|in|for) )?`;
const WHOSE_EN = '(?:(?:all |both |each |every )?(?:the |this |that |these |those |our |his |her |their |my |a |an |every |each |all )?)';
const ASKED_EN = new RegExp(
  [
    String.raw`^${DO_EN} (?:up |down |over )?${WHOSE_EN}${OF_IT_EN}${WHOSE_EN}(?:(?!my |app|zood|tool|menu|title bar|tab|ring|home|accent|highlight)\S+ )?${PART_EN}(?= |$)(?! (?:fillable|bar|lists?|panels?|panes?|buttons?|icons?|tools?|tabs?|view)\b)`,
    String.raw`^(?:(?:i|we) (?:want|need|d like|would like|prefer) )?(?:the|this|that|these|those|our) (?:(?!app|tool|menu|tab|ring|home)\S+ )?${PART_EN}(?= )(?! (?:bar|lists?|panels?|panes?|buttons?|icons?|tools?|tabs?|view)\b)(?: \S+){0,4}? (?:${COLOUR_EN}|bigger|smaller|larger|big|small|large|huge|tiny|bold|italic|wider|narrower|thicker|thinner|arabic|english|left|right|cent(?:er|re)|middle|top|bottom|up|down|hidden)(?= |$)`,
  ].join('|'),
);

const DO_AR =
  '(?:[اتن]?(?:غير|بدل|عدل|كبر|صغر|خل|خلي|حط|ضع|اخف|خف|خفي|شيل|لون|حول|قلب|سو|سوي|جعل|نقل|حرك|ترجم|وسع|ضيق|عرض|رفع|نزل|قلل|زيد|زود|وسط|استبدل|صحح|صلح|كتب|سود|غمق|فتح لون|دور|لف|ثخن|طول|قصر|بعد|قرب)(?:ي|وا)?)';
const OF_IT_AR = '(?:(?:لون|الوان|حجم|خط|لغه|مكان|موقع|مقاس|شكل|محاذاه|نوع|ستايل|عرض|ارتفاع|طول|خلفيه|كتابه|نص|كلام) ){0,2}(?:(?:في|حق|حقت|مال) )?';
const THE_PART_AR = `(?:(?:هذا|هذي|هذه|هذاك|كل|جميع) )?(?:(?:ال|هال|لل|بال)${PART_AR}|${JOINED_AR})`;
const ASKED_AR = new RegExp(
  [
    `^${DO_AR} (?:لي )?${OF_IT_AR}${THE_PART_AR}(?= |$)(?! قابل)`,
    `^(?:(?:ابي|ابغي|ابغا|اريد|ودي|نبي|احتاج|لو سمحت|ممكن) )*${THE_PART_AR}(?: \\S+){0,3}? (?:${COLOUR_AR}|(?:ا)?(?:كبر|صغر)|كبير|كبيره|صغير|صغيره|عريض|بولد|مايل|مائل|(?:بال|ب|ال|لل)?(?:عربي|عربيه|انجليزي|انجليزيه|انقليزي)|(?:علي |ل|لل|ب|في )?(?:ال)?(?:يمين|يسار|وسط|نص|فوق|تحت))(?= |$)`,
  ].join('|'),
);

// Where on a page words stand. ZOOD's own are in its menus, its tools, its answers, on its buttons and the screen.
const OWN_AR = '(?:تطبيق|برنامج|قائمه|قوائم|ادوات|حلقه|شاشه|ازرار|زر|ايقونات|ايقونه|واجهه|نافذه|نوافذ|اجابات|ردود)';
const THERE_EN = String.raw`(?:up|down|over) (?:there|here)|(?:that is |that s |which is )?(?:at|on|in|under|below|above|over|near|beside|next to|inside) (?!(?:(?:the|this|that|each|every|my|your) )?(?:app|zood|tool|menu|tab|ring|home|island|panel|settings|side|bar|answer|button|icon|screen|display|interface|window|arabic|english|${COLOUR_EN}))(?:(?:the|this|that|each|every|my) )?\S+`;
const THERE_AR = `(?:اللي )?(?:فوق|تحت|(?:في |ب|علي |من )?(?:اعلي|اسفل|راس|ذيل|بدايه|نهايه|اول|اخر|وسط|يمين|يسار)|(?:في |علي |ب|جنب )(?:ال|هال|هذي ال|هذا ال)?(?:صفحه|ورقه|غلاف|ملف|مستند|نموذج|خطاب|عقد|وسط|اعلي|اسفل|يمين|يسار|نص|${PART_AR}))(?: (?:ال|هال)(?!${OWN_AR})\\S+)?`;
const THE_WORDS_THERE = new RegExp(
  String.raw`^${DO_EN} ${WHOSE_EN}${OF_IT_EN}${WHOSE_EN}(?:text|writing|letters|font|words|wording) (?:${THERE_EN})(?: \S+){0,4}? (?:to |into |in )?(?:${COLOUR_EN}|bigger|smaller|larger|bold|italic|arabic|english)(?= |$)|` +
    `^${DO_AR} ${OF_IT_AR}(?:ال|هال|هذا ال)(?:نص|كتابه|حروف|كلام) ${THERE_AR}(?= |$)`,
);

// The text itself, in another colour or language; bigger, it may be ZOOD's own that is meant.
const THE_TEXT = new RegExp(
  String.raw`^${DO_EN} (?:the |this |that |all the |my )?(?:text|writing|letters|font)(?: to be| to| into| in)? (?:${COLOUR_EN}|bold|italic|arabic|english)(?= |$)|` +
    `^${DO_AR} (?:لون )?(?:ال|هال|هذا ال)(?:نص|كتابه|حروف)(?: (?:الي|ل))? (?:${COLOUR_AR}|(?:بال|ب|ال|لل)(?:عربي|عربيه|انجليزي|انجليزيه|انقليزي))(?= |$)|` +
    // «الكلام» is also what ZOOD says aloud: the page's when it has a colour, or a place («اللي فوق»).
    `^${DO_AR} (?:لون )?(?:ال|هال)كلام(?: اللي(?: \\S+){1,3}?)? (?:الي |باللون |لون |ب)?(?:ال)?${COLOUR_AR}(?= |$)|^${DO_AR} (?:لون )?(?:ال|هال)كلام اللي (?!(?:في |علي |ب)(?:ال|هال)?${OWN_AR})(?:فوق|تحت|في|بال|ب|علي|قدامي|يمين|يسار)\\S*(?= |$)`,
);

const bare = (words: string) => normalize(words).replace(/['’]/g, ' ').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/ +/g, ' ').trim();

/** Whether `words`, with the courtesies off, ask for something of one thing on the page. */
export function asksOfAPart(words: string): boolean {
  const said = bare(words);
  return ASKED_EN.test(said) || ASKED_AR.test(said) || THE_TEXT.test(said) || THE_WORDS_THERE.test(said);
}

const CHANGED = new RegExp(
  String.raw`\b(?:${COLOUR_EN}|colou?r|bigger|smaller|larger|big|small|large|enlarge|shrink|increase|decrease|resize|font|bold|italic|wider|thicker|thinner|arabic|english|move|align|translate)\b|` +
    `(?:^| )(?:${COLOUR_AR}|لون|[اتن]?(?:كبر|صغر)(?:ي|ه|ها)?|كبير|كبيره|صغير|صغيره|عريض|خط|حجم|(?:بال|ب|ال|لل|ل)?(?:عربي|عربيه|انجليزي|انجليزيه|انقليزي)|انقل|حرك|ترجم)(?= |$)`,
);
// Where it is to stand. Of something put there, "my signature at the bottom", it is where it goes.
const PLACED = /\b(?:left|right|cent(?:er|re)|middle|top|bottom|up|down)\b|(?:^| )(?:علي |ب|ل|لل)?(?:ال)?(?:يمين|يسار|وسط|فوق|تحت)(?= |$)/;
const PUTS = /^(?:please )?(?:put|add|insert|write|type)\b|^[اتن]?(?:حط|ضع|ضيف|اضف|كتب)(?= |$)/;
/** Whether what is asked of it is another look, size, language or place, which Edit does by hand and no command of ZOOD's by itself. */
export function wantsItOtherwise(words: string): boolean {
  const said = bare(words);
  return CHANGED.test(said) || (PLACED.test(said) && !PUTS.test(said));
}
