import { normalize } from '../ai/chat/commands';
import { siteAsked } from './followUp';
import { refersBack } from './journal';
import { ASK_TOOLS } from './plan';
import type { AskTool } from './plan';
import { opensPdfs, settingAsked } from './settingsBook';
import { shortcutAsked } from './shortcuts';

/**
 * Ask ZOOD's planner: what the person said, cut into the separate things
 * they want, before anything is done.
 *
 * Until 0.4.37 every request went through a row of word rules, and the
 * first rule that matched took the whole message; the model could then
 * only answer with one action. "Turn on dark mode and summarise this" turned
 * dark mode on and dropped the summary, and a question beside a task was
 * lost. Now the model reads the message once and marks where each thing
 * begins and what kind of thing it is; each part is then done by the lane
 * made for it, with the person's own words for that part.
 *
 * Three things keep a small model honest here:
 * - It never rewrites the request. For each part it copies the person's
 *   own words and then names their kind, and a grammar built from the
 *   message lets it copy nothing else: a part cannot be translated,
 *   reworded or made up, and each lane gets the words as they were said.
 * - What it leaves out is looked at again (`readPlan`): words it copied
 *   into no part, and that ask for something, become a question to answer.
 * - Its label for a part is checked against the part's own words
 *   (`settle`): a quick tool runs only when the words name it, a reminder
 *   is kept only when the words ask for one. A label the words do not bear
 *   out becomes a question to answer, which never does the wrong thing.
 * Its instructions never change, so the engine reads them once and keeps
 * them (`ai.rs`, `Prefixes`).
 */

export const STEP_KINDS = ['tool', 'answer', 'web', 'remember', 'file', 'do'] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** The files Ask ZOOD makes from an answer or a search. */
export const FILE_TYPES = ['pdf', 'word', 'excel', 'powerpoint'] as const;
export type FileType = (typeof FILE_TYPES)[number];

export interface Step {
  kind: StepKind;
  /** The person's own words for this step, as they said them. */
  words: string;
  /** For a "tool" step, the quick tool. */
  tool?: AskTool;
  /** For a "file" step, the file to make. */
  file?: FileType;
}

/** At most this many steps are planned: more is a list to read, not a request. */
export const MOST_STEPS = 6;
/** At most this many parts once the plan is put right: what is beyond stays with the last. */
export const MOST_PARTS = 8;
/** The grammar is built from this many of the message's words; a longer message ends in its last part. */
const MOST_WORDS = 160;

/** The planner's instructions, the same for every request (kept by the engine). */
export const PLANNER_PROMPT = [
  'You split what a person said to Ask ZOOD, an assistant on their computer, into the separate things they want. The message may be spoken and messy, in Arabic, English or both. Reply with JSON only.',
  '',
  'Each part has a "kind":',
  '- "tool": run a ZOOD quick tool now on the selected files or the open document. "tool" is one of: compress (make smaller), word, excel, powerpoint (convert the PDF to that), text (take the text out), images (pages to pictures), ocr (read a scan), combine (merge files), protect (add a password), unlock (remove the password), rotate, extract (take pages out), split, resize (page size), numbers (page numbers), watermark, sign, topdf (pictures or Office files to PDF).',
  '- "answer": a question to answer, or something to explain, summarise, translate, calculate, plan, advise on, or recall from an earlier conversation. Asking HOW to do something ("how do I…", "tell me how to…", «كيف…») is a question: "answer", never "tool".',
  '- "web": needs the internet now: search the web, today\'s prices, news, weather.',
  '- "remember": a fact or a reminder to keep for later ("remember that…", "remind me to…", «ذكرني», «تذكر إن»).',
  '- "file": make a new file from the answer or the search before it. "type" is one of: pdf, word, excel, powerpoint.',
  '- "do": anything else to do: change a setting, open a website or an app, find a document, write a reply or an email, click or show something on the screen, make a presentation about a subject.',
  '',
  'Rules:',
  '- One part for each separate thing, in the order said. A message often holds two, three or four things. Never drop one.',
  '- "words" is that part of the message, copied exactly as the person said it, in their language. Never translate or reword.',
  '- Opening a website and what to look for there is one "do" part. Several things to find in one search are one part.',
  '- When unsure, use "answer".',
  '',
  'Examples:',
  'compress this and tell me how do I add a signature',
  '{"steps":[{"words":"compress this","kind":"tool","tool":"compress"},{"words":"tell me how do I add a signature","kind":"answer"}]}',
  'شغل الوضع الليلي وذكرني اتصل على أمي ووش الطقس اليوم في جدة',
  '{"steps":[{"words":"شغل الوضع الليلي","kind":"do"},{"words":"ذكرني اتصل على أمي","kind":"remember"},{"words":"وش الطقس اليوم في جدة","kind":"web"}]}',
  'search the web for the best laptops for accountants, save it as a PDF and make a presentation of it',
  '{"steps":[{"words":"search the web for the best laptops for accountants","kind":"web"},{"words":"save it as a PDF","kind":"file","type":"pdf"},{"words":"make a presentation of it","kind":"file","type":"powerpoint"}]}',
  'افتح يوتيوب ودور على شرح اكسل',
  '{"steps":[{"words":"افتح يوتيوب ودور على شرح اكسل","kind":"do"}]}',
].join('\n');

/** The message as the planner is given it and as the grammar is built from: its words, single-spaced. */
export function plannerTurn(words: string): string {
  return wordsOf(words).join(' ');
}

function wordsOf(text: string): string[] {
  return text.split(/\s+/u).filter(Boolean);
}

/** A word as a grammar literal: as it stands inside a JSON string. */
function literal(word: string): string {
  const inJson = JSON.stringify(word).slice(1, -1);
  return `"${inJson.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

const quoted = (text: string) => `"\\"${text}\\""`;

// «و…» joined to a word of three letters or more: the "and" the part may begin after.
const JOINED_AND = /^و(?=.{3,})/u;
// A comma, a full stop or a question mark that closes a clause, on its last word.
const CLAUSE_END = /[,،;؛.!?؟]+$/u;
// Words that begin with a «و» of their own: «وورد» is Word, not "and" before another word.
const OWN_WAW =
  /^(?:ال)?(?:وورد|وورده|ويندوز|واتساب|واتس|وثيقه|وثائق|وثيقتي|ورقه|ورق|اوراق|وقت|وقتي|وزاره|وكاله|وظيفه|وحده|واحد|واحده|واجهه|وضع|وسط|وصف|وصل|وزن|ويب|واي|وجه|وجهه|ولد)(?:ه|ها|هم|ي|ك|نا)?$/u;

/** Whether the word begins with an "and" joined to it: «وحوّله» does, «وورد» and «وثيقة» do not. */
function joinsWithAnd(word: string): boolean {
  if (!/^و\S{2,}/u.test(word)) return false;
  return !OWN_WAW.test(normalize(word.replace(CLAUSE_END, '')));
}

/**
 * The plan's shape, for this message: one to `MOST_STEPS` parts, each a
 * run of words that stand together in the message (an Arabic «و» joined
 * to the first may be left off, and a comma or a full stop after the
 * last), then its kind.
 */
export function planGrammar(words: string): string {
  const said = wordsOf(words).slice(0, MOST_WORDS);
  const more = Array.from({ length: MOST_STEPS - 1 }, () => '("," step)?').join(' ');
  const kinds = STEP_KINDS.filter((kind) => kind !== 'tool' && kind !== 'file').map(quoted).join(' | ');
  const lines = [
    `root ::= "{\\"steps\\":[" step ${more} "]}"`,
    'step ::= "{\\"words\\":\\"" span "\\",\\"kind\\":" kind "}"',
    `kind ::= "\\"tool\\",\\"tool\\":" tool | "\\"file\\",\\"type\\":" type | ${kinds}`,
    `tool ::= ${ASK_TOOLS.map(quoted).join(' | ')}`,
    `type ::= ${FILE_TYPES.map(quoted).join(' | ')}`,
  ];
  const starts: string[] = [];
  said.forEach((word, i) => {
    const next = i + 1 < said.length ? ` (" " w${i + 1})?` : '';
    // The last word of a part without the mark that ends its clause.
    const bare = word.replace(CLAUSE_END, '');
    const here = bare && bare !== word ? `(${literal(word)}${next} | ${literal(bare)})` : `${literal(word)}${next}`;
    lines.push(`w${i} ::= ${here}`);
    starts.push(`w${i}`);
    if (JOINED_AND.test(word)) {
      const cut = word.slice(1);
      const cutBare = cut.replace(CLAUSE_END, '');
      lines.push(`v${i} ::= ${cutBare && cutBare !== cut ? `(${literal(cut)}${next} | ${literal(cutBare)})` : `${literal(cut)}${next}`}`);
      starts.push(`v${i}`);
    }
  });
  lines.push(`span ::= ${starts.length ? starts.join(' | ') : '"?"'}`);
  return lines.join('\n');
}

const KIND_SET = new Set<string>(STEP_KINDS);
const TOOL_SET = new Set<string>(ASK_TOOLS);
const FILE_SET = new Set<string>(FILE_TYPES);

/* ------------------------------------------------ what a run of words asks for */

// What joins two parts, left at the end of the first or the start of the next: "and", "then", «ثم», «وبعدين», a comma.
const TRAILING_JOIN =
  /(?:[\s,،;؛.]+|\s(?:and|then|also|plus|after that|afterwards)|(?:^|\s)(?:ثم|وبعدين|بعدين|وبعدها|بعدها|وكمان|كمان|وبعد كذا|بعد كذا))+$/iu;
const LEADING_JOIN = /^(?:[\s,،;؛.]+|(?:and|then|also|plus|after that|afterwards)\s|(?:ثم|وبعدين|بعدين|وبعدها|بعدها|وكمان|كمان)\s)+/iu;
// A word that begins a new part by itself.
const JOIN_WORD = /^(?:and|then|also|plus|afterwards|ثم|بعدين|وبعدين|بعدها|وبعدها|كمان|وكمان)$/u;

// Courtesies and lead-ins in front of the thing itself: "please", "can you", "first", «لو سمحت», «ابيك», «طيب».
const LEAD_IN =
  /^(?:(?:and|then|also|plus|so|ok|okay|well|now|first|next|finally|lastly|after that|afterwards|please|pls|kindly|just|can you|could you|would you|will you|i want you to|i need you to|i would like you to|i d like you to|i want to|i need to|lets|let s|hey zood|zood|um|uh|like|basically|actually|what i (?:need|want) is|what i d like is|the first thing is|first of all)(?: |$))+/;
const LEAD_IN_AR =
  /^(?:(?:ثم|بعدين|وبعدين|بعدها|وبعدها|كمان|وكمان|طيب|اسمع|اول شي|بعد كذا|لو سمحت|من فضلك|فضلا|رجاء|رجاءا|ممكن|ابيك|ابغاك|ابي|ابغي|ابغا|بغيت|اريد|اريدك|ودي|تقدر|احتاج|محتاج|نبي|نبغي|نبغا|يا زود|زود|يعني|بس|لو|اممم|امم|اللي ابيه|اللي ابغاه|اللي ابغيه|اللي اريده|اللي احتاجه|اول شي انك|اول شي|انك)(?: |$))+/;

/** The words as they are compared, without the courtesies and joining words in front. */
function plainOf(words: string): string {
  let said = normalize(words);
  for (let before = ''; before !== said; ) {
    before = said;
    said = said.replace(LEAD_IN, '').replace(LEAD_IN_AR, '');
  }
  return said;
}

// A question, from its first words: "what…", "how…", "tell me…", «وش…», «كم…», «قل لي…».
const STARTS_ASKING =
  /^(?:what|whats|how|why|when|where|who|whom|whose|which|is|are|am|was|were|does|did|do (?:you|i|we|they)|can (?:i|we|it)|could (?:i|we|it)|should|would (?:it|i|we)|will (?:it|this|that|there|the|i|we)|tell me|explain|describe|define|any idea|remind me (?:what|when|where|who|which|why|how|if|whether))(?= |$)|^و?(?:وش|ايش|شو|كيف|شلون|ليش|لماذا|ماذا|ما هو|ما هي|ماهو|ماهي|متي|وين|اين|مين|من هو|من هي|كم|هل|قل لي|قول لي|قلي|قولي|تقول لي|اشرح|فهمني|علمني|عرفني|ذكرني (?:وش|ايش|متي|وين|مين|كيف|كم|ليش|هل|اذا))(?= |$)/;

// "how do I…", "how to…", «كيف…», «شلون…», «وش طريقة…»: a question about doing, never the doing.
const ASKS_HOW =
  /\b(?:how (?:do|can|could|would|should|to|does)|how'?s|what(?:'s| is) the (?:way|best way)|tell me how|show me how|explain how|teach me)\b|(?:^|\s)و?(?:كيف|كيفيه|شلون|اشلون|وش طريقه|ايش طريقه|ما طريقه|علمني|فهمني|اشرح)(?=\s|$)/u;

/** Whether the words ask how something is done. */
export function asksHow(words: string): boolean {
  return ASKS_HOW.test(normalize(words));
}

// "where is the insurance file", «وين ملف وثيقة التأمين»: something to find on the computer, never a question for words alone.
const FINDS =
  /^(?:where (?:is|are|s|did i (?:put|save))|find|locate|look for)(?= ).*\b(?:files?|documents?|pdfs?|contracts?|invoices?|folders?|polic(?:y|ies)|reports?|letters?|receipts?)\b|^و?(?:وين|اين|فين|دور|دورلي|دور لي)(?= ).*(?:ملف|مستند|عقد|فاتوره|مجلد|وثيقه|تقرير|خطاب|ايصال)/;

/** Whether the words ask where a file is, or to find one. */
function asksToFind(words: string): boolean {
  return FINDS.test(plainOf(words));
}

/** Whether the words begin as a question does: "what…", "tell me…", «كم…», or ask how something is done. */
function startsAsking(words: string): boolean {
  return !ASKED_SMALLER.test(normalize(words)) && (STARTS_ASKING.test(plainOf(words)) || asksHow(words));
}

/**
 * Whether the words are a question: they begin as one, or end with a
 * question mark and do not begin as a command ("can you compress this?" is
 * a command said politely).
 */
function asks(words: string): boolean {
  if (startsAsking(words)) return true;
  if (ASKED_SMALLER.test(normalize(words)) || !/[?؟]\s*$/u.test(words.trim())) return false;
  const said = plainOf(words);
  return !STARTS_DOING.test(said) && !STARTS_TOOL.test(said);
}

// Something made of words, answered in words: a translation, a summary, a sum, a comparison, a joke.
const TEXT_TASK =
  /\b(?:translate|summari[sz]e|sum up|shorten|rewrite|rephrase|paraphrase|proofread|calculate|compute|compare|brainstorm|recommend|suggest|advise|joke|poem|story)\b|(?:^| )و?(?:ترجم|لخص|اختصر|اعد صياغه|صحح|احسب|قارن|اقترح|انصح|نكته|قصه|قصيده)\S*(?= |$)/;

// A thing to do, from its first word: "open…", "make…", «افتح…», «غيّر…».
const STARTS_DOING =
  /^(?:open|go|turn|switch|make|set|change|enable|disable|show|hide|click|press|type|send|find|search|write|reply|close|start|stop|play|pause|save|print|copy|paste|delete|move|rename|sort|tidy|organi[sz]e|download|upload|zoom|scroll|select|put|add|remove|create|launch|run|use|fill|attach|book|schedule)(?= |$)|^و?(?:افتح|روح|شغل|طف|طفي|اطفي|غير|بدل|خل|سو|حط|اضغط|اكتب|ارسل|دور|ابحث|رد|سكر|اقفل|وقف|احفظ|اطبع|انسخ|الصق|احذف|انقل|رتب|نظم|حمل|نزل|كبر|صغر|حدد|ضيف|اضف|شيل|عبي|ورني|وريني|اعرض|استخدم)\S*(?= |$)|^و?[تين](?:فتح|ضغط|كتب|رسل|بحث|قفل|حفظ|طبع|نسخ|لصق|حذف|نقل|ضيف|عرض|ستخدم|طفي|روح|شغل|غير|بدل|خلي|سوي|حط|دور|رد|سكر|وقف|رتب|نظم|حمل|نزل|كبر|صغر|حدد|شيل|عبي|وريني)(?:ه|ها|هم|لي)?(?= |$)|^و?ا(?:سوي|حط|غير|دور|رتب|شيل|شغل|نزل|حمل|كبر|صغر|بدل|نظم)(?:ه|ها|هم)?(?= |$)/;

/**
 * The words that name each quick tool, in both languages, as a person says
 * them of a file (compared after `normalize`). Kept narrow: «دور لي العقد» is
 * "find", not Rotate; «اضغط على الزر» is "press", not Compress; "make a
 * presentation" is a deck to write, not PDF to PowerPoint.
 */
const TOOL_NAMES: Record<AskTool, RegExp> = {
  compress:
    /\b(?:compress|shrink)\w*|\b(?:reduce|cut|lower) (?:the |its |their )?(?:file )?size\b|\bmake (?:it|this|that|them|these|those|(?:the|this|that|my|these|those) (?:pdfs?|files?|documents?|docs?|attachments?)) (?:much |a bit |a little |way )?(?:smaller|lighter)\b|\b(?:smaller|lighter) (?:file|pdf|size)\b|(?:^| )و?(?:ت|ي)?صغر(?:ه|ها|هم)?(?: لي)?(?: (?:هذا|هذه|هذي|هاذا|هاذي|ذا|ذي|ذلك|ذاك|تلك|هذول|هاذول))?(?: (?:ه|ها)?(?:ال)?(?:ملف|مستند|حجم|pdf)\S*| pdf|$)|(?:^| )و?(?:ا|ت)ضغط(?:ه|ها|هم)?(?: لي)?(?:(?: (?:هذا|هذه|هذي|هاذا|هاذي|ذا|ذي|ذلك|ذاك|تلك|هذول|هاذول))? (?:ه|ها)?(?:ال)?(?:ملف|مستند|حجم|pdf)\S*|$)|(?:تصغير|ضغط|قلل|خفف|اصغر)(?: (?:هذا|هذه|هذي|هاذا|هاذي|ذا|ذي|ذلك|ذاك|تلك|هذول|هاذول))? (?:ال)?(?:ملف|حجم)\S*/,
  word: /\b(?:to|into|as|in) (?:a |an )?(?:ms )?(?:word|docx?)\b|\bword (?:file|document|doc|format|version)\b|\bdocx\b|(?:^| )(?:ل|لل|الي |ب)?(?:ال)?(?:وورد|ورد|word)(?= |$)/,
  excel: /\bexcel\b|\bxlsx?\b|\bspreadsheet\b|(?:^| )(?:ل|لل|الي |ب)?(?:ال)?(?:اكسل|اكسيل)(?= |$)/,
  powerpoint:
    /\b(?:to|into|as) (?:a |an )?(?:power ?point|pptx?|slides|presentation)\b|\bpptx\b|(?:حول|تحويل)\S*(?: \S+){0,2} (?:ل|لل|الي )?(?:ال)?(?:بوربوينت|باوربوينت|بور بوينت|عرض تقديمي|شرائح)|(?:^| )(?:ل|لل|الي )(?:ال)?(?:بوربوينت|باوربوينت|بور بوينت)(?= |$)/,
  text: /\b(?:extract|take|pull|get|copy|grab) (?:out )?(?:all )?(?:the )?text\b|\btext (?:out|only)\b|\b(?:to|as|into) (?:plain )?(?:text|txt)\b|\btxt\b|(?:استخرج|طلع|اسحب|انسخ)\S*(?: لي)? (?:ال)?(?:نص|نصوص|كلام)\S*|(?:^| )(?:ل|الي )(?:نص|تكست)(?= |$)/,
  images:
    /\b(?:to|into|as) (?:images?|pictures?|photos?|jpe?gs?|pngs?)\b|\bpages? (?:to|into|as) (?:images?|pictures?)\b|\b(?:images?|pictures?) of (?:the |each |every )?pages?\b|(?:ال)?صفح\S*(?: \S+){0,2} صور|(?:^| )(?:ل|الي )(?:ال)?صور(?= |$)|(?:حول|خل)\S*(?: \S+){0,2} صور(?= |$)|(?:^| )(?:ال)?pdf (?:يصير |تصير )?(?:ل|الي )?صور(?= |$)/,
  ocr: /\bocr\b|\bscan(?:ned)?\b.{0,24}\b(?:text|read|recogni[sz]e|searchable)|\brecogni[sz]e (?:the )?text\b|\bsearchable\b|\bread (?:the |this )?scan|(?:ال)?تعرف علي (?:ال)?نص|قابل للبحث|ممسوح\S*|مصور\S*(?: \S+){0,3} (?:ال)?نص|سكانر|\b(?:text|words)\b.{0,24}\bscan(?:ned)?\b/,
  combine:
    /\b(?:combine|merge)\w*|\bjoin (?:them|these|the files|the pdfs)\b|\bone (?:pdf|file) (?:out )?(?:of|from) (?:these|them|all|both|the (?:two|three|files|pdfs))\b|\bput (?:them|these|those|the|both)(?: \S+){0,3} together\b|\b(?:into|in|as) (?:one|a single) (?:file|pdf|document)\b|(?:^| )و?(?:ا|ت)?دمج(?:ه|ها|هم)?(?= |$)|(?:^| )و?(?:اجمع|ضم)(?:ه|ها|هم)?(?: \S+){0,2} (?:ال)?(?:ملف|ملفات|pdf)\S*|(?:ملف|pdf) واحد|(?:ملف|مستند|عقد)\S*(?: \S+){0,2} (?:مع بعض|ببعض|في بعض)(?= |$)/,
  protect:
    /\bprotect\w*|\bpassword\b|\bencrypt\w*|\block (?:it|this|the (?:file|pdf|document))\b|(?:^| )و?(?:احم|احمي|حمايه|شفر|تشفير|اقفل)(?:ه|ها)?(?= |$)|كلمه (?:ال)?(?:سر|مرور)|باسورد|(?:ال)?رقم (?:ال)?سري/,
  unlock:
    /\bunlock\w*|\b(?:remove|take off|delete|drop) (?:the |its )?(?:password|protection|lock)\b|\bdecrypt\w*|\btake (?:the )?password off\b|(?:فك|شيل|ازل|ازاله|احذف|حذف|الغ)\S*(?: \S+){0,2} (?:ال)?(?:كلمه (?:ال)?(?:سر|مرور)|باسورد|قفل|حمايه|تشفير|رقم (?:ال)?سري)|فك (?:ال)?(?:قفل|تشفير|حمايه)|\bpassword\b.{0,60}\b(?:remove|delete|drop|get rid of|take off|strip)\b(?! (?:the |all |every |any )?(?:last |first |blank |empty |extra )?pages?\b)|(?:كلمه (?:ال)?(?:سر|مرور)|باسورد|رقم (?:ال)?سري)(?: \S+){0,6} و?(?:شيل|احذف|ازل|الغ|فك)(?:ه|ها)(?= |$)/,
  rotate:
    /\brotat\w*|\bflip\b|\bsideways\b|\bupside down\b|\bturn (?:it|them|this page|the pages?|page \d+)\b(?! (?:on|off|into|to)\b)|(?:^| )و?(?:تدوير|دور(?:ه|ها)|دور(?: (?:هذا|هذه|هذي|هاذا|هاذي|ذا|ذي|ذلك|ذاك|تلك|هذول|هاذول))? (?:ال)?(?:صفح|ملف|ورق)\S*|(?:لف|اقلب)(?:ه|ها)?(?: (?:ال)?(?:صفح|ملف|ورق)\S*)?|(?:تدور|تلف|تقلب) (?:ال|ها?ل)?صفح\S*|مقلوب\S*|اعدل (?:ال)?صفح\S*)(?= |$)/,
  extract:
    /\b(?:extract|take out|pull out|keep only|save only)\b.{0,24}\bpages?\b|\bextract pages?\b|\bpages? \d+ ?(?:-|to|through|and) ?\d+\b.{0,16}\b(?:out|only|new)\b|(?:استخرج|طلع|اسحب|خذ)\S*(?: لي)?(?: \S+){0,2} (?:ال)?صفح\S*|صفح\S* (?:من )?\d+ (?:الي|ل|-) ?\d+/,
  split: /\bsplit\w*|\bseparate (?:the |each |every )?(?:pages?|file|pdf)\b|\bdivide (?:the |this )?(?:file|pdf|document)\b|\b(?:one|a) (?:file|pdf) (?:per|for each) page\b|(?:^| )و?(?:ت?قسم|تقسيم|ا?فصل|تفصل)(?:ه|ها)?(?= |$)|كل صفحه (?:في|ب) ?ملف/,
  resize: /\bresiz\w*|\bpage size\b|\b(?:to|as) (?:a[345]|letter|legal)\b|\b(?:a4|a3|a5|letter) size\b|(?:حجم|مقاس|قياس) (?:ال)?(?:صفح|ورق)\S*|(?:مقاس|قياس|ورق) a[345]|غير\S* (?:ال)?مقاس/,
  numbers: /\bpage numbers?\b|\bnumber (?:the |all |each )?pages?\b|\bnumbering\b|\badd numbers\b|(?:^| )و?[تيا]?(?:رقم|ترقيم|ارقام)\S*(?: (?:هذا|هذه|هذي|هاذا|هاذي|ذا|ذي|ذلك|ذاك|تلك|هذول|هاذول))? (?:ال)?صفح\S*|(?:^| )و?ترقيم(?= |$)|(?:^| )و?رقم(?:ه|ها)(?= |$)/,
  watermark: /\bwatermark\w*|\bstamp\b|علامه مائيه|(?:^| )و?(?:ختم|اختم)\S*(?= |$)/,
  sign: /\bsign\b(?! (?:in|up|out|off|into|on)\b)|\bsignature\b|\bsigning\b|(?:^| )و?(?:ا|ت)?وقع(?:ه|ها|لي)?(?= |$)|(?:^| )و?(?:توقيع|امض|امضاء|امضي)\S*(?= |$)|حط\S* (?:ال)?توقيع\S*/,
  topdf: /\b(?:to|into|as) (?:a |one )?pdf\b|\bmake (?:a |one )?pdf (?:of|from|out of)\b|\bpdf (?:of|from) (?:this|these|the|my) (?:pictures?|images?|photos?|word|excel|files?)\b|(?:^| )(?:ل|الي |الي ملف |لملف )pdf(?= |$)|(?:حول|خل)\S*(?: \S+){0,2} (?:ل|الي )?(?:ملف )?pdf(?= |$)|(?:^| )pdf(?= |$)(?=.*[\u0600-\u06ff])|[\u0600-\u06ff].* pdf(?= |$)|\b(?:word|excel|powerpoint|files?|documents?|pictures?|images?|photos?)(?: (?:files?|documents?|sheets?))? a pdf\b/,
};

// The tools that only add something. "Remove the watermark", «شيل الترقيم» ask for the opposite, which is none of them.
const TAKES_OFF = '\\b(?:remove|delete|take off|take out|get rid of|strip|erase|clear|without)\\b(?: (?!and\\b|then\\b|add\\b|put\\b|insert\\b)\\S+){0,3} ';
const TAKES_OFF_AR = '(?:^| )و?(?:شيل|احذف|ازل|الغ|امسح)(?:ي|وا)?(?: لي)? (?:ال)?';
const UNDOES: Partial<Record<AskTool, RegExp>> = {
  watermark: new RegExp(`${TAKES_OFF}(?:watermarks?|stamps?)\\b|${TAKES_OFF_AR}(?:علامه (?:ال)?مائيه|ختم)|بدون (?:ال)?(?:علامه|ختم)`),
  numbers: new RegExp(`${TAKES_OFF}(?:page numbers?|numbering|numbers)\\b|${TAKES_OFF_AR}(?:ترقيم|ارقام (?:ال)?صفح\\S*)|بدون (?:ال)?(?:ترقيم|ارقام)`),
  sign: new RegExp(`${TAKES_OFF}signatures?\\b|${TAKES_OFF_AR}(?:توقيع|امضاء)\\S*|بدون (?:ال)?(?:توقيع|امضاء)`),
};
const ADDS = ['watermark', 'numbers', 'sign'] as const;

// What a file is, in Arabic, when it is no PDF.
const NO_PDF = '(?:وورد|ورد|اكسل|اكسيل|بوربوينت|باوربوينت|عرض|صوره|صور|نص|word|docx?|excel|xlsx?|power ?point|pptx?)';
const A_PDF = '(?:الي |لملف |ملف |بصيغه |ل|ك |ك)*pdf';
const OF_IT = '(?:من|عن) (?:(?:هذا|هذه|هذي|هال|ذا) )?(?:ملف |ملفات )?';
const INTO_PDF = new RegExp(`(?:^| )(?:ها|هال|ال|لل|ل|ب)?${NO_PDF}(?: (?!و?ا?ل?pdf(?: |$))\\S+){0,4}? ${A_PDF}(?= |$)|(?:^| )(?:ال)?pdf ${OF_IT}(?:ها|هال|ال)?${NO_PDF}(?= |$)`, 'u');
const OUT_OF_PDF = new RegExp(
  `(?:^| )(?:ال|لل)?pdf(?: (?!من |عن )\\S+){0,4}? (?:الي |لملف |ملف |بصيغه |ك )*(?:لل|ل|ك)?${NO_PDF}(?= |$)|(?:^| )(?:ملف )?${NO_PDF} ${OF_IT}(?:ال)?pdf(?= |$)`,
  'u',
);

// «بدون كلمة سر» wants the password off; "nobody should open it without one" wants it on.
const WITHOUT_PASSWORD = /\bwithout (?:a |the |any |its )?password\b|\bno password\b|(?:بدون|بلا|من غير) (?:ال)?(?:كلمه (?:ال)?(?:سر|مرور)|باسورد|رقم (?:ال)?سري)/;
const KEEPS_OUT = /\b(?:open|opens|opened|read|access|see|get in)\b|(?:^| )(?:محد|ما ?حد|احد|لا|ما) |(?:^| )(?:ي|ت|ين)(?:فتح|نفتح|قرا|شوف|دخل)\S*(?= |$)/;

/** PDF in one way, however it is written: «بي دي اف», «البي دي اف», «لبي دي اف», "ال PDF". */
function withPdf(words: string): string {
  return normalize(words)
    .replace(/(^| )(و?(?:ال|لل|ل|ب|ك)?)(?:بي دي ?ا?ف|بيدياف)(?:ات)?(?= |$)/g, '$1$2pdf')
    .replace(/(^| )(ال|لل|ل|ك) (?=pdf(?: |$))/g, '$1$2');
}

/**
 * Which way an Arabic request turns a file: the kind named last is what is
 * wanted («حول الوورد الى بي دي اف»), or the first when the last stands after
 * "from" («سو لي وورد من البي دي اف»). Null when only one kind is named.
 */
function turnedInto(said: string): 'pdf' | 'other' | null {
  if (!/[\u0600-\u06ff]/.test(said)) return null;
  const into = INTO_PDF.test(said);
  const out = OUT_OF_PDF.test(said);
  return into === out ? null : into ? 'pdf' : 'other';
}

/**
 * The quick tools the words name. In Arabic "this" may stand between the
 * verb and the thing («صغّر هذا الملف», «رقّم هذه الصفحات»): the island's
 * scripted run showed the list taking such a step for a click. One wording
 * can sound like two tools:
 * "remove the password" is Unlock, not Protect; "take the text out" is
 * Text, not Extract pages; "this Word file to PDF" is To PDF, not Word.
 */
export function toolsNamed(words: string): AskTool[] {
  const said = withPdf(words);
  const turn = turnedInto(said);
  let named = ASK_TOOLS.filter((tool) => TOOL_NAMES[tool].test(said) || (tool === 'topdf' && turn === 'pdf') || (tool === 'compress' && (WANTED_SMALLER.test(plainOf(words)) || ASKED_SMALLER.test(normalize(words)))));
  // «خل ملفات بي دي اف تنفتح عند زود» is about which program opens them.
  if (opensPdfs(words)) named = named.filter((tool) => tool !== 'topdf');
  const drop = (...tools: AskTool[]) => {
    named = named.filter((tool) => !tools.includes(tool));
  };
  if (named.includes('protect') && WITHOUT_PASSWORD.test(said) && !KEEPS_OUT.test(said)) named = ['unlock', ...named.filter((tool) => tool !== 'unlock')];
  if (named.includes('unlock')) drop('protect');
  // Pictures or Word files into one PDF is To PDF, which joins them.
  if (named.includes('combine') && turn === 'pdf') drop('combine');
  for (const tool of ADDS) if (named.includes(tool) && UNDOES[tool]!.test(said)) drop(tool);
  if (named.includes('text')) drop('extract');
  if (named.includes('topdf')) {
    // "PDF to Word" names where it goes after the PDF; "Word to PDF" before it.
    const made = /\b(?:to|into|as) (?:a |an )?(?:ms )?(?:word|docx?|excel|xlsx?|power ?point|pptx?|images?|pictures?|text|txt)\b/.test(said) || turn === 'other';
    // A PDF spoken of with something else to do to it («اضغط البي دي اف») is not one to be made.
    const spoken = turn === null && /[\u0600-\u06ff]/.test(said) && (/(?:^| )(?:و?ال|لل|ب)pdf(?= |$)/.test(said) || named.length > 1);
    if (made || spoken) drop('topdf');
    else drop('word', 'excel', 'powerpoint', 'images');
  }
  return named;
}

/** Whether the words name this quick tool. */
export function namesTool(tool: AskTool, words: string): boolean {
  return toolsNamed(words).includes(tool);
}

// A quick tool is asked for with one of these in front: "compress…", "add…", «صغّر…», «حط…».
const STARTS_TOOL =
  /^(?:compress|shrink|reduce|cut|lower|make|convert|export|turn|change|save|add|put|insert|stamp|protect|lock|encrypt|unlock|remove|decrypt|rotate|flip|extract|take|pull|keep|split|separate|divide|combine|merge|join|resize|number|watermark|sign|ocr|scan|recogni[sz]e|get|copy|grab)(?= |$)|^و?(?:ت|ي)?(?:صغر|اضغط|ضغط|قلل|خفف|حول|صدر|ضيف|اضف|حط|احم|احمي|اقفل|شفر|فك|شيل|ازل|الغ|دور|لف|اقلب|اعدل|استخرج|طلع|اسحب|خذ|قسم|افصل|ادمج|دمج|اجمع|ضم|رقم|وقع|اوقع|امض|اختم|غير|خل)\S*(?= |$)|^(?:[ان]حول|[ان]صدر|تحويل|تصدير|[ان]خلي)\S*(?= |$)/;

/** A file wanted smaller, without a word for the doing (`plainOf` takes "I want" off): "I need this PDF smaller", «ابي الملف اصغر», «الملف كبير ابي اصغره» (the ring's size was offered, 2027-01-01). */
const WANTED_SMALLER = new RegExp(
  [
    String.raw`^(?:(?:(?:i|we) )?(?:want|need|would like|d like) )?(?:this|the|my) (?:file|pdf|document) (?:to be )?(?:much |a bit |a little )?(?:smaller|lighter)(?: (?:to|for|so) .*)?$`,
    String.raw`^(?:this|the|my) (?:file|pdf|document)(?: is| s)? (?:way |much |far |a bit )?too (?:big|large|heavy)(?: (?:to|for) (?:the )?(?:e-?mail|send|upload|attach|share|whatsapp|teams|outlook|attachment)\b.*)?$`,
    String.raw`^(?:(?:ابي|ابغي|ابغا|اريد|ودي|احتاج|خل|خلي) )?(?:هذا )?(?:ال)?(?:ملف|مستند|بي دي اف)(?:ي|نا)? (?:يصير |يكون )?(?:حجمه )?(?:اصغر|اخف)(?: (?:شوي|بكثير))?(?: (?:عشان|علشان|لل|ل)\S*.*)?$`,
    String.raw`^(?:هذا )?(?:ال)?(?:ملف|مستند|بي دي اف)(?:ي|نا)? (?:حجمه )?(?:مره |جدا |واجد |وايد )?(?:كبير|ثقيل|ضخم)(?: (?:مره|جدا|واجد|وايد|شوي))?(?: (?:على|علي) (?:الايميل|البريد|الواتساب|الارسال|الرفع))?(?: و?(?:ابي|ابغي|ابغا|ودي|ممكن|تقدر))?(?: [اتن]?(?:صغر|خفف|ضغط|قلل)(?:ه|وه|ها|لي|لي اياه)?(?: شوي)?)?$`,
    // To a size: "get this pdf under 5 MB" (the computer extra judge, 2027-01-01). "The file is under 5 MB" says it is.
    String.raw`^(?:(?:i |we )?(?:(?:can|could) (?:you|we|i) )?(?:get|make|need|want|keep|bring|take|squeeze|shrink|cut|push|have) )?(?:this|the|my|a) (?:file|pdf|document)(?: size)? (?:(?:has|needs|have|must|should|to|be|stay|get|down|a bit) )*(?:to|under|below|less than|smaller than|lighter than|no more than|at most|within|around|about) (?:\d+(?:[. ]\d+)?|an?|one|two|three|five|ten) ?(?:mb|kb|megs?|mega|megabytes?|kilobytes?)(?= |$).*$`,
    String.raw`^(?:(?:ابي|ابغي|ابغا|اريد|ودي|احتاج|خل|خلي|لازم|نزل|قلل|صغر|ضغط|ضغطه) )?(?:هذا |حجم )?(?:ال)?(?:ملف|مستند|بي دي اف)(?:ي|نا)? (?:(?:يصير|يكون|ينزل|حجمه|لازم) )*(?:الي |ل ?|اقل من |تحت |اصغر من |ما يزيد عن |ما يتعدي |في حدود |حدود )[\d٠-٩]+(?:[. ][\d٠-٩]+)? ?(?:ميجا|ميقا|ميغا|ميجابايت|ميغابايت|كيلو|كيلوبايت|mb|kb)(?= |$).*$`,
  ].join('|'),
  'u',
);

/** One kind of file wanted as another, without a word for turning it: «سو لي بي دي اف من ملف الوورد», «أبي الوورد يصير بي دي اف», "I need this Word file as a PDF". Which way it goes, `turnedInto` says. */
const KIND = `(?:(?:هذا|هذه|هذي) )?(?:الي |لملف |ملف |نسخه |بصيغه |ك )*(?:ها|هال|ال|لل|ل|ك)?(?:${NO_PDF}|pdf)`;
const WANTED_AS = new RegExp(
  [
    String.raw`^(?:(?:عندي|معي|هذا|خل|خلي|خله|[اتن]?سو|[اتن]?سوي|[اتن]?عمل|[اتن]?حفظ|[اتن]?جهز|[اتن]?طلع|عطني|اعطني|ابي|ابغي|ابغا|اريد|ودي|احتاج|نحتاج|لي|لنا) )*${KIND}(?: (?!و?(?:ال)?pdf)\S+){0,2} (?:(?:من|و?(?:ابي|ابغا|ابغي|اريد|نبي|نبغا)(?:ه|ها|هم)?|[يت](?:صير|كون|تحول|طلع|نحفظ)) )*${KIND}(?: (?:هذا|هذي|هذه|ذا))?(?: (?:لو سمحت|الحين|الان|اليوم|بكره|بسرعه|من فضلك|(?:عشان|علشان|قبل|بعد) .*))?$`,
    String.raw`^(?:(?:i |we )?(?:have|got|want|need|save) )?(?:a|an|the|this|that|my|these|those)? ?(?:word|excel|powerpoint|docx?|xlsx?|pptx?|picture|image|photo)s?(?: files?| documents?| sheets?| presentations?| reports?| letters?| contracts?)?(?: (?:and )?(?:i|we) (?:want|need|d like|would like) (?:it|them))? (?:as|to be) (?:a |one )?pdf$`,
  ].join('|'),
  'u',
);
// Nothing but from what to what: «وورد الى بي دي اف».
const TURNED_ONLY = new RegExp(`^${KIND} (?=الي |ل(?:لل|ل)?(?:ملف |pdf))${KIND}$`, 'u');
// A file wanted, and not one said to be there: «الملف وورد مو بي دي اف», «عندي وورد ونسخة بي دي اف».
const WANTING = /(?:^| )(?:و?(?:ابي|ابغي|ابغا|ابغى|بغيت|اريد|ودي|احتاج|نحتاج|محتاج|نبي|نبغي|نبغا)(?:ه|ها|هم)?|خل|خلي|خله|ت?سو|ت?سوي|[ات]عمل|[ات]حفظ|جهز|طلع|عطني|اعطني|لو سمحت|من فضلك)(?= |$)|^(?!.*[\u0600-\u06ff])/u;
const NOT_SO = /(?:^| )(?:و?(?:مو|مهو|ليس|ليست|ما|لا|بدون|او|ولا))(?= |$)/u;

/**
 * The same, to a size and put as a question: "can I have this at 2 MB?", "can this be 5 MB instead?",
 * «هل تقدر تخلي الملف أقل من ٥ ميجا؟» (the computer extra judge, 2027-01-01). "Is it under 5 MB?" only asks.
 */
const SIZE_SAID = String.raw`(?:[\d٠-٩]+(?:[. ][\d٠-٩]+)?|an?|one|two|three|five|ten) ?(?:mb|kb|megs?|megabytes?|kilobytes?|(?:ميجا|ميقا|ميغا|كيلو)(?:بايت)?)(?= |$)(?! (?:file|pdf|limit|attachment|upload))`;
const TO_A_SIZE_EN = '(?:(?:to|be|made|down|back|at|in|under|below|less|smaller|lighter|no|more|than|most|within|around|about|only|just) )+';
const THE_FILE_EN = '(?:it|this|that|(?:this|the|my|that) (?:file|pdf|document|contract|report)(?: size)?)';
const ASKED_SMALLER = new RegExp(
  [
    String.raw`^(?:please )?(?:(?:can|could|would|will) (?:you|we|i)|is there (?:a|any) way (?:to|i can|you can)|is it possible to) (?:please )?(?:make|get|have|bring|take|keep|put|cut|squeeze|reduce|shrink|compress|give me) (?:me )?${THE_FILE_EN} ${TO_A_SIZE_EN}${SIZE_SAID}`,
    String.raw`^(?:can|could) ${THE_FILE_EN} be ${TO_A_SIZE_EN.replace(/\+$/, '*')}${SIZE_SAID}`,
    String.raw`^(?:هل )?(?:لو سمحت )?(?:تقدر|تقدرين|ممكن|تستطيع|بامكانك|يمديك|فيه طريقه|في طريقه) (?:ان )?[تاني]?(?:خلي|سوي|صير|كون|نزل|وصل|جيب|خفض|قلل|صغر|ضغط|خفف)(?:ه|ها|لي)? (?:(?:هذا |هذي |حجم )*(?:ال)?(?:ملف|مستند|عقد|تقرير|بي دي اف)(?:ي|نا)? )?(?:(?:يصير|يكون|حجمه|الي|ل|ب|بحجم|اقل من|تحت|اصغر من|اخف من|في حدود|حدود|ما يزيد عن|ما يتعدي) ?)*${SIZE_SAID}`,
  ].join('|'),
  'u',
);

// «هل ممكن تدمج الملفين؟»: a request, as «ممكن تدمج الملفين» is, and no question whether it can be done.
const POLITELY_ASKED = /^\s*هل (?=(?:ممكن|تقدر|تقدرين|تستطيع|بامكانك|بإمكانك|يمديك) (?:انك |إنك |ان |أن )?ت)/;

/** The one quick tool these words ask for, when they are a command for it and nothing else. */
export function toolCommand(asked: string): AskTool | null {
  const words = asked.replace(POLITELY_ASKED, '');
  if (ASKED_SMALLER.test(normalize(words))) return 'compress';
  if (asks(words)) return null;
  if (WANTED_SMALLER.test(plainOf(words))) return 'compress';
  const said = withPdf(plainOf(words));
  const turned = TURNED_ONLY.test(said) || (WANTED_AS.test(said) && WANTING.test(normalize(words)) && !NOT_SO.test(normalize(words)));
  if (!turned && !STARTS_TOOL.test(plainOf(words))) return null;
  const named = toolsNamed(words);
  return named.length === 1 ? named[0]! : null;
}

// "remember that…", "remind me to…", "don't forget…", «ذكرني», «تذكر إن», «لا تنسى», «سجل عندك».
const TO_REMEMBER =
  /\b(?:remember|remind|don ?t forget|do not forget|note (?:that|down)|keep in mind|make a note)\b|(?:^|\s)و?(?:ذكرني|ذكريني|تذكر|تذكري|اذكر|لا تنس|لا تنسي|لاتنس|سجل عندك|احفظ عندك|خل في بالك|خلي في بالك|(?:احفظ|سجل)(?: لي| عندك)? ان(?:ه|ي|ها|هم|نا)?(?= ))/u;
// "remind me what…", «ذكرني وش…»: asks to be told, not to be reminded later.
const ASKS_TO_BE_TOLD =
  /\b(?:remind me|remember) (?:what|when|where|who|which|why|how|if|whether)\b|(?:ذكرني|ذكريني|تذكر) (?:وش|ايش|متي|وين|مين|كيف|كم|ليش|هل|اذا (?:كان|كانت|في|فيه))(?=\s|$)/u;
// "Remind me when I get home to water the plants", "if it rains": the moment to speak up, not something to be told.
const WHEN_IT_COMES =
  /\bremind me (?:when|if|once|after|before) (?:.* to (?!be\b)[a-z]+|(?:i|we|you|he|she|they|it|someone|somebody|nobody|anyone) (?:am |is |are |do not |don ?t |does not |doesn ?t )?(?!was|were|had|did|got|went|came)[a-z]+(?<!ed)\b)/u;
const STARTS_REMEMBER =
  /^(?:remember|remind me|wake me|alert me|(?:set|give me|send me) (?:an? |the )?(?:reminder|alarm|alert)|don ?t let me forget|don ?t forget|do not forget|note that|note down|keep in mind|make a note)(?= |$)|^و?(?:ذكرني|ذكريني|نبهني|نبهيني|صحني|صحيني|قومني|لا تخليني انس[يى]?|تذكر|تذكري|لا تنس|لا تنسي|لاتنس|سجل عندك|احفظ عندك|خل في بالك|خلي في بالك|(?:احفظ|سجل)(?: لي| عندك)? ان(?:ه|ي|ها|هم|نا)?)(?= |$)/;

// "Remind me at 9", «نبهني», "don't forget to call Sara": somebody is to speak up later. "Remember that Sara sends the reminders" is a fact.
const TO_BE_REMINDED =
  /\b(?:remind|alert|wake) (?:me|us)\b|\blet me forget\b|\b(?:set|give|send)(?: me)? (?:an? |the )?(?:reminder|alarm|alert)\b|\b(?:don ?t forget|do not forget|remember) to\b|(?:^|\s)و?ت?(?:ذكرني|ذكريني|ذكرنا|نبهني|نبهيني|صحني|صحيني|قومني)(?=\s|$)|(?:تخليني|تخلني|تخلوني) انس/u;

const REMINDER_EN = String.raw`(?:reminder|alarm|alert|timer|countdown|notification)`;
const AT_A_TIME_EN = String.raw`(?:in (?:\S+ ){1,3}(?:seconds?|minutes?|mins?|hours?|days?|weeks?)|at (?:\d|noon|midnight|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b)|when it(?: s| is) (?:\d|time|noon|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b)|when (?:the )?time)`;
const REMINDER_AR = '(?:ال)?(?:منبه|تنبيه|تذكير|م[ؤو]قت|عداد تنازلي)';
/** The same, said another way: "ping me in ten minutes", "put a reminder on Sunday", "remind Sara to…", «حط منبه», «سوي لي تنبيه». */
const REMINDED_TOO = new RegExp(
  [
    String.raw`^(?:(?:please|can you|could you|will you|and|then|also|hey|zood) )*(?:ping|nudge|buzz|poke|notify|beep) me\b`,
    String.raw`^(?:(?:please|can you|could you|will you|and|then|also|hey|zood) )*(?:tell|text|message|call|let) me (?:know )?(?:\S+ )?${AT_A_TIME_EN}`,
    String.raw`^(?:(?:please|can you|could you|will you|and|then|also|hey|zood) )*remind (?!me\b|us\b)\S+(?: \S+)? to\b`,
    String.raw`^(?:(?:please|can you|could you|will you|and|then|also|hey|zood) )*(?:set|put|add|create|make|start|schedule|give|get|need|want|i need|i want|i would like|i d like|we need)(?: me| us| up)?(?: an?| the| my| another)?(?: \S+)? ${REMINDER_EN}\b(?! (?:sound|tone|settings?|email|template|letter|message|text|bar)\b)`,
    String.raw`^و?(?:(?:لو سمحت|ممكن|زود|يا زود|بعدين|وبعدين) )*(?:(?:ت?فكر|ت?ذكر|ت?نبه|ت?صحي?)(?:ني|يني|نا)(?= \S)|رن علي(?= |$))`,
    String.raw`^و?(?:(?:لو سمحت|ممكن|زود|يا زود) )*(?:حط|سو|سوي|تسوي|تحط|اضبط|ضبط|اعمل|اضف|ضيف|شغل|عطني|اعطني|ابي|ابغي|ابغا|اريد|احتاج|جهز|خل)(?: لي| لنا)? ${REMINDER_AR}(?= |$)`,
    String.raw`^و?(?:(?:لو سمحت|ممكن|زود|يا زود) )*(?:(?:قل|قول|قولي) لي|قلي|علمني|خبرني|بلغني) (?:(?:لما|اذا|يوم|وقت) (?:تصير|صارت|يصير|تجي|جت) |(?:علي |في |مع )?الساعه (?!كم)|بعد (?!كم)\S+ ?(?:ساع|دقي|يوم))`,
    String.raw`^و?(?:ذكر|نبه|فكر) (?!ان|اني|انه|لي|عن|فيها|في|بال)\S+ (?:[تي]\S{2,}|انه? [تي]\S+|ان [تي]\S+)`,
    String.raw`(?:^| )لا يفوتني(?= )`,
  ].join('|'),
  'u',
);

/**
 * Whether the words ask to be reminded. Nothing in ZOOD speaks up at a time:
 * such a request is kept as a note, and says so. "Remind me tomorrow at 9 to
 * call Sara" was ticked "Done", and 9 o'clock would have passed in silence
 * (the tester, 2026-12-31).
 */
export function asksToBeReminded(words: string): boolean {
  const said = normalize(words);
  return (TO_BE_REMINDED.test(said) || REMINDED_TOO.test(said)) && (!ASKS_TO_BE_TOLD.test(said) || WHEN_IT_COMES.test(said));
}

/** The same, and it is what the sentence begins with: "about the rent" and "the summary" in it are only what to be reminded of. */
export function startsAsAReminder(words: string): boolean {
  const said = normalize(words).replace(/^(?:(?:please|can you|could you|will you|would you|hey|zood|لو سمحت|ممكن|يا زود|زود) )+/u, '').replace(/^ت(?=ذكرني|نبهني|صحيني)/u, '');
  return asksToBeReminded(words) && (STARTS_REMEMBER.test(said) || REMINDED_TOO.test(said));
}

/** Whether the words ask for something to be kept for later. */
export function asksToRemember(words: string): boolean {
  const said = normalize(words);
  return (TO_REMEMBER.test(said) && !ASKS_TO_BE_TOLD.test(said)) || asksToBeReminded(words);
}

// "remember that…", «تذكر إن…»: what stands in front of the fact itself.
const REMEMBER_LEAD = /^(?:(?:please|and|also|then)\s+)*(?:remember|note|keep in mind|make a note|don['’]?t forget|do not forget)(?:\s+that)?[\s:,]+/i;
const REMEMBER_LEAD_AR =
  /^و?(?:تذكر|تذكري|لا تنس[ىي]?|سجل عندك|احفظ عندك|خل في بالك|خلي في بالك|(?:احفظ|سجل)(?:\s+لي)?(?=\s+(?:ان|أن|إن|انه|أنه|إنه)\s))(?:\s+(?:ان|أن|إن|انه|أنه|إنه))?[\s:،]+/u;

/** The fact to keep, without "remember that" in front; a reminder is kept as it was said. */
export function factOf(words: string): string {
  const said = words.replace(/\s+/g, ' ').trim();
  const fact = said.replace(REMEMBER_LEAD, '').replace(REMEMBER_LEAD_AR, '').trim();
  return (fact.length >= 3 ? fact : said).slice(0, 400);
}

// The internet named, or something only today knows: prices, news, weather, scores.
const NEEDS_WEB =
  /\b(?:web|internet|online|google|search|look up|research|browse|today|tonight|tomorrow|right now|currently|latest|newest|current|this week|price|prices|cost|news|weather|forecast|score|stock|exchange rate|flight)\b|(?:النت|الانترنت|انترنت|الويب|قوقل|جوجل|ابحث|بحث|دور لي في|اليوم|الليله|بكره|بكرا|غدا|الحين|حاليا|احدث|اخر|هالاسبوع|سعر|اسعار|تكلفه|اخبار|خبر|طقس|الجو|نتيجه مباراه|سهم|صرف)/u;
// The search itself, from its first words: "search the web for…", «ابحث في النت عن…».
const STARTS_SEARCH =
  /^(?:search|look up|google|research|browse)(?: \S+){0,3} (?:the )?(?:web|internet|net|online|google)(?= |$)|^(?:search|google|research) (?:the web |online )?(?:for|about)(?= |$)|^و?(?:ابحث|دور|دورلي|قوقل|جوجل)(?: لي)?(?: \S+){0,2} (?:في |ب|علي |من )?(?:ال)?(?:نت|انترنت|ويب|قوقل|جوجل)(?= |$)/;

/** Whether the words need the internet now. */
export function needsWeb(words: string): boolean {
  return NEEDS_WEB.test(normalize(words));
}

const FILE_NAMES: Record<FileType, RegExp> = {
  pdf: /pdf|بي دي اف/u,
  word: /\bword\b|\bdocx?\b|وورد|ورد/u,
  excel: /excel|\bxlsx?\b|spreadsheet|sheet|table|اكسل|اكسيل|جدول|شيت/u,
  powerpoint: /power ?point|\bpptx?\b|slides|presentation|deck|بوربوينت|باوربوينت|عرض|شرائح/u,
};
const A_FILE = /\b(?:file|document|report|save|export|keep)\b|(?:ملف|مستند|تقرير|احفظ|صدر)/u;
// A file is made with one of these: "make…", "save it as…", "put it in…", «سوّ لي…», «احفظه…», «حطه في…».
const MAKES_FILE =
  /\b(?:make|create|save|export|put|keep|turn|convert|give me|write|build|generate|prepare|produce|add)\b|(?:^| )و?(?:سو|سوي|اعمل|احفظ|حط|صدر|حول|جهز|اكتب|طلع|خل|ضيف|اضف)\S*(?= |$)|(?:^| )و?(?:عطني|اعطني|هات|هاتي|ابيه|ابيها|ابغاه|ابغاها)(?= |$)/;
// Nothing but the file: "and a presentation", "as a PDF too", «وبعدين عرض بوربوينت».
const ONLY_A_FILE =
  /^(?:(?:a|an|as|in|into|to|the|one) )*(?:pdf|word|excel|power ?point|presentation|slides|deck|spreadsheet|sheet|table|docx?|xlsx?|pptx?)(?: (?:file|document|version|sheet|too|as well|of it|of that|of them|from it))*$|^و?(?:ملف |عرض |جدول |شيت )*(?:pdf|وورد|ورد|اكسل|اكسيل|بوربوينت|باوربوينت|عرض تقديمي|شرائح|جدول|عرض)(?: (?:كمان|ايضا|منه|منها|عنه|عنها|فيه|فيها|بعد))*$/;

/** The file the words name, if they name one. */
export function fileNamed(words: string): FileType | null {
  const said = normalize(words);
  return FILE_TYPES.find((type) => FILE_NAMES[type].test(said)) ?? null;
}

/** The file these words ask to be made, when making it is all they ask: "save it as a PDF", «وحطه في جدول اكسل». */
export function fileAsked(words: string): FileType | null {
  const named = fileNamed(words);
  if (!named || asks(words)) return null;
  const said = plainOf(words);
  return MAKES_FILE.test(said) || ONLY_A_FILE.test(said) ? named : null;
}

// "read this to me", "read the page aloud", «اقرا لي الصفحة»: something to say aloud, from its first words.
const READS_OUT = /^read (?:this|it|that|me|aloud|out|the (?:email|message|page|text|letter|article|reply|document|file))(?= |$)|^و?(?:اقرا|اقرالي|اقراه|اقراها|اقري)(?= |$)/;

// "send it to Khalid", "email this to my boss", «ارسله لمحمد»: handed to someone, never a part of the tool before it.
const SENDS = /^(?:send|email|e mail|mail|forward|share|whatsapp|text) (?:it|this|that|them|these|the |a |an |my |me )|^و?(?:ارسل|ابعث|ابعت|شارك|ارفق)(?:ه|ها|هم|لي)?(?= |$)/;
// The words speak of a file, a page, or the thing just named ("it", «الملف», «…ه»).
const ABOUT_A_FILE =
  /\b(?:files?|pdfs?|documents?|docs?|pages?|scans?|attachments?|contracts?|invoices?|reports?|receipts?|it|this|that|these|those|them)\b|(?:ملف|ملفات|مستند|مستندات|صفح|ورق|عقد|عقود|فاتوره|فواتير|وثيقه|وثائق|تقرير|تقارير|هذا|هذي|هاذا|هاذي|هذه|هالملف)|(?:ه|ها|هم)(?= |$)/u;

// What a thing is, said before what to do with it: "this is a scanned invoice", "this PDF has a password", «هذي فاتورة مصورة».
const STATES =
  /^(?:(?:this|that|these|those)(?: \S+){0,3} (?:is|s|are|was|were|has|have|looks|seems)|(?:it|here|there) (?:is|s|are|has)|i (?:have|ve got|got)|we (?:have|ve got))(?= |$)|^(?:هذا|هذي|هاذا|هاذي|هذه|هذول|هاذول|عندي|معي|فيه|هنا)(?= )|^هال\S+(?= )/;
// "read the text in it", «اقرا النص اللي فيها»: the words of a scan, wanted out of it.
const READS_TEXT = /^read (?:all )?(?:the |its )?(?:text|words|writing)(?= |$)|^و?(?:اقرا|اقري|اقرالي)(?: لي)? (?:ال)?(?:نص|نصوص|كلام|مكتوب)\S*(?= |$)/;
// A quick tool's verb said to the thing itself, in Arabic: «صغره», «حولها», «وقعه». A stem that is also a
// noun («رقم», «دور», «قسم», «ضغط») is a verb here only with the thing joined to it.
const TOOL_VERB_AR =
  /^و?(?:صغر|اضغط|قلل|خفف|صدر|احم|احمي|اقفل|شفر|شيل|ازل|الغ|احذف|اقلب|اعدل|استخرج|طلع|اسحب|افصل|ادمج|اجمع|وقع|اوقع|امض|اختم|حط|ضيف|اضف|سو|سوي|خل|خلي)(?:ه|ها|هم|لي)?(?= |$)|^و?(?:حول|فك|دور|لف|قسم|ضم|رقم|دمج|غير|ضغط)(?:ه|ها|هم)(?= |$)/;
// A word a noun follows: "a sign", "the stamp", "my scan" are things, not commands.
const BEFORE_A_NOUN = /^(?:a|an|the|my|your|his|her|its|our|their|this|that|these|those|of|no|any|some|another|each|every|one|two|three)$/;

/** What a run of words is, when it can stand as a part by itself. */
interface Seen {
  kind: StepKind;
  tool?: AskTool;
  file?: FileType;
}

// "…and how to live off grid", «…وكيفية العيش»: after a joining word this names a subject ("books about
// gardening and how to live off grid"); the question is "how do I…", «وكيف…».
const NAMES_A_HOW = /^how to(?= |$)|^و?كيفيه(?= |$)/;

/**
 * What these words are when they stand alone as one thing to do, by rules
 * that are seldom wrong: a question, a quick tool's command, a file to make
 * (`source`: there is an answer or a search before them to make it from), a
 * fact to keep, a search, a website or one of ZOOD's settings. Null when no
 * rule knows them: they then stay with the part they were said in.
 * `later`: the words come after others in the message.
 */
function standsAlone(words: string, source: boolean, later = false): Seen | null {
  if (asksToRemember(words) && STARTS_REMEMBER.test(plainOf(words))) return { kind: 'remember' };
  // By how the words begin: a run cut out of a longer question ends with its question mark and is no question.
  if (startsAsking(words) && !(later && NAMES_A_HOW.test(plainOf(words)))) return { kind: 'answer' };
  const file = source ? fileAsked(words) : null;
  if (file) return { kind: 'file', file };
  const tool = toolCommand(words);
  if (tool) return { kind: 'tool', tool };
  const said = plainOf(words);
  if (STARTS_SEARCH.test(said)) return { kind: 'web' };
  if (TEXT_TASK.test(said.split(' ').slice(0, 2).join(' '))) return { kind: 'answer' };
  if (siteAsked(words) || settingAsked(words)) return { kind: 'do' };
  // "Read this page to me", «اقرا لي الصفحة»: the window's words said aloud.
  if (READS_OUT.test(said)) return { kind: 'do' };
  // An app's everyday command by its name ("print", "close the tab"), or something to send: its own thing to do.
  if (shortcutAsked(words) !== null || SENDS.test(said)) return { kind: 'do' };
  return null;
}

/** `standsAlone` for words the message may have joined with «و»: tried as they stand, then without it. */
function seenIn(words: string, source: boolean, later = false): { seen: Seen; bare: boolean } | null {
  const whole = standsAlone(words, source, later);
  if (whole) return { seen: whole, bare: false };
  if (!JOINED_AND.test(words.trim())) return null;
  const cut = standsAlone(words.trim().slice(1), source, later);
  return cut ? { seen: cut, bare: true } : null;
}

// "…and look for a laptop bag", «…ودور على شاحن ايفون»: what to look for on the site just named.
const LOOKS_THERE = /^(?:look for|search for|find|look up|search|buy|order|show me)(?= |$)|^و?(?:دور|دورلي|ابحث|شوف|طلع|اشتر|اطلب)\S*(?: لي)?(?: (?:علي|عن))?(?= |$)/;

/** A few words that neither ask nor tell anything to do: "you know", "that's all", «يعني كذا». */
function saysNothing(words: string): boolean {
  if (words.trim().split(/\s+/).length > 3) return false;
  if (asks(words) || refersBack(words)) return false;
  const said = plainOf(words);
  return !TEXT_TASK.test(said) && !STARTS_DOING.test(said) && !STARTS_TOOL.test(said) && seenIn(words, true) === null && statedThen(words) === null;
}

/** Whether the words are something to do or to answer by themselves, and not only a few words in front of it ("ok listen,", «طيب اسمع،»). */
function isAThing(words: string, source: boolean): boolean {
  if (seenIn(words, source)) return true;
  const said = plainOf(words);
  return STARTS_DOING.test(said) || STARTS_TOOL.test(said);
}

/**
 * What a thing is, then what to do with it ("this is a scanned invoice,
 * read the text in it"; «هذي فاتورة مصورة اقرا النص اللي فيها»): the words
 * before a quick tool's command and from it on. Null when the words are no
 * such statement, or state something and go on to no tool.
 */
function statedThen(words: string): { head: string; tail: string } | null {
  if (!STATES.test(plainOf(words))) return null;
  const said = wordsOf(words);
  for (let i = 1; i < said.length; i++) {
    if (BEFORE_A_NOUN.test(normalize(said[i - 1]!))) continue;
    const tail = said.slice(i).join(' ');
    const plain = plainOf(tail);
    const verb = /^[؀-ۿ]/u.test(plain) ? TOOL_VERB_AR.test(plain) : STARTS_TOOL.test(plain);
    if (verb || READS_TEXT.test(plain)) return { head: said.slice(0, i).join(' '), tail };
  }
  return null;
}

/** The one quick tool a statement goes on to ask for: "this PDF has a password, I know it, just remove it please" is Unlock. */
function toolAfterStating(words: string): AskTool | null {
  const named = toolsNamed(words);
  const tool = named[0];
  if (named.length !== 1 || !tool) return null;
  const stated = statedThen(words);
  if (!stated || !ABOUT_A_FILE.test(normalize(stated.tail))) return null;
  // The command names the tool itself, or brings the word that does ("…a scan… read the text").
  return toolCommand(stated.tail) === tool || !toolsNamed(stated.head).includes(tool) ? tool : null;
}

// A word that is a command's verb elsewhere, named as a thing here: "my new number 0555…", "a copy of…", "the scan is…".
const NAMED_NOT_TOLD = /^\S+ (?:of|is|are|was|were|has|have|\d\S*)(?= |$)/;
// A question's first word, without the "is" and "are" every statement holds.
const LINKS = /^(?:is|are|am|was|were|does|did|should)(?= |$)/;
// «رقم سري», «رقم الملف»: a number named, not "number the pages".
const A_NUMBER = /^و?(?:رقم|ارقام)(?! (?:ال)?صفح)(?= |$)/;

/** Whether somewhere in the words something is told or asked: a command's first word, a search, a question. */
function tellsSomething(words: string): boolean {
  const said = wordsOf(words);
  for (let i = 1; i < said.length; i++) {
    if (BEFORE_A_NOUN.test(normalize(said[i - 1]!))) continue;
    const plain = plainOf(said.slice(i).join(' '));
    if (READS_TEXT.test(plain) || STARTS_SEARCH.test(plain) || STARTS_REMEMBER.test(plain)) return true;
    if (STARTS_ASKING.test(plain) && !LINKS.test(plain)) return true;
    if (!STARTS_DOING.test(plain) && !STARTS_TOOL.test(plain)) continue;
    if (/^[؀-ۿ]/u.test(plain) ? !A_NUMBER.test(plain) : !NAMED_NOT_TOLD.test(plain)) return true;
  }
  return false;
}

/** Whether the words only say what the thing is, asking and telling nothing: "this is a scanned invoice", «هذي فاتورة مصورة». */
function onlyStates(words: string): boolean {
  if (wordsOf(words).length > 12 || asks(words) || asksToRemember(words)) return false;
  const said = plainOf(words);
  if (!STATES.test(said) || TEXT_TASK.test(said) || WANTS.test(normalize(words))) return false;
  return !tellsSomething(words) && seenIn(words, true) === null;
}

/**
 * Whether a file these words name is one to make now. "Put it in Excel" and
 * «سوّ لي ملف PDF» say so themselves; "and a presentation" only goes on from
 * a file asked for just before it ("make a PDF of it and a presentation").
 * After anything else the same words name a thing: "the difference between
 * a PDF and a Word document".
 */
function makesFileHere(words: string, before: StepKind | null): boolean {
  return MAKES_FILE.test(plainOf(words)) || before === 'file';
}

/* ------------------------------------------------------- the plan, put right */

/** One part of the message: a run of its words and what they are. `kind` is null for words the model put in no part. */
interface Piece {
  at: number;
  end: number;
  kind: StepKind | null;
  tool?: AskTool;
  file?: FileType;
  /** The «و» joined to the first word is not part of it. */
  bare?: boolean;
}

/** A word as it is compared: without the mark that ends its clause. */
const bare = (word: string) => word.replace(CLAUSE_END, '');

/** Where copied words stand in the message: looked for from `next` on, then anywhere; by their sense when not letter for letter. */
function placeOf(copied: string[], said: string[], next: number): { at: number; end: number; bare: boolean } | null {
  if (copied.length === 0) return null;
  const order = [
    ...Array.from({ length: Math.max(0, said.length - next) }, (_, k) => next + k),
    ...Array.from({ length: Math.min(next, said.length) }, (_, k) => k),
  ];
  const same = (there: string | undefined, word: string, first: boolean, loose: boolean) => {
    if (there === undefined) return false;
    if (there === word || bare(there) === bare(word)) return true;
    if (first && (there === `و${word}` || bare(there) === `و${bare(word)}`)) return true;
    if (!loose) return false;
    const a = normalize(there).replace(/^و(?=.{3,})/u, '');
    const b = normalize(word).replace(/^و(?=.{3,})/u, '');
    return a !== '' && a === b;
  };
  // Copied without the «و» the message joins to its first word: «ولخص» as «لخص», «ووش» as «وش».
  const cut = (at: number) => {
    const there = said[at] ?? '';
    const word = copied[0]!;
    if (there === word || bare(there) === bare(word)) return false;
    return bare(there) === `و${bare(word)}` || normalize(there) === `و${normalize(word)}`;
  };
  for (const loose of [false, true]) {
    for (const at of order) {
      if (copied.every((word, j) => same(said[at + j], word, j === 0, loose))) return { at, end: at + copied.length, bare: cut(at) };
    }
  }
  // Reworded on the way (a model without the grammar): from its first word that is in the message to its last that follows.
  const first = order.find((at) => same(said[at], copied[0]!, true, true));
  if (first === undefined) return null;
  const lastWord = copied[copied.length - 1]!;
  let end = first + 1;
  for (let at = first + 1; at < Math.min(said.length, first + copied.length + 3); at++) if (same(said[at], lastWord, false, true)) end = at + 1;
  return { at: first, end, bare: cut(first) };
}

/** The model's parts as it gave them, each put back where its words stand in the message, in the order said, none inside another. */
function partsOf(text: string, said: string[]): Piece[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const list = (raw as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(list)) return null;
  const marks: Piece[] = [];
  let next = 0;
  for (const item of list.slice(0, MOST_STEPS)) {
    if (!item || typeof item !== 'object') continue;
    const { words: copied, kind, tool, type } = item as Record<string, unknown>;
    if (typeof kind !== 'string' || !KIND_SET.has(kind) || typeof copied !== 'string') continue;
    if (kind === 'tool' && !(typeof tool === 'string' && TOOL_SET.has(tool))) continue;
    if (kind === 'file' && !(typeof type === 'string' && FILE_SET.has(type))) continue;
    const found = placeOf(wordsOf(copied), said, next);
    if (!found) continue;
    next = found.end;
    marks.push({
      ...found,
      kind: kind as StepKind,
      ...(kind === 'tool' ? { tool: tool as AskTool } : {}),
      ...(kind === 'file' ? { file: type as FileType } : {}),
    });
  }
  if (marks.length === 0) return null;
  // In the order said, none inside another. A part that is the end of the one before it is where the next thing
  // starts: the one before ends there. A part said again is one; said again with more, the more is its own.
  marks.sort((a, b) => a.at - b.at);
  const parts: Piece[] = [];
  for (const mark of marks) {
    const before = parts[parts.length - 1];
    if (!before || mark.at >= before.end) parts.push(mark);
    else if (mark.at > before.at) {
      // In the middle of the one before: a word of it said again (a small model now and then repeats one), no part.
      if (mark.end < before.end) continue;
      // Its last words said again are the same: «احم الملف» then «الملف» as a file to make is one thing, said once.
      if (!isAThing(said.slice(mark.at, mark.end).join(' '), true)) continue;
      before.end = mark.at;
      parts.push(mark);
    } else if (mark.end > before.end) parts.push({ ...mark, at: before.end, bare: false });
  }
  return parts;
}

// A word that joins what follows to what stands before it, in the middle of a clause: "…that", "…to", «…ان».
const GLUE_EN = /^(?:that|to)$/;
const GLUE_AR = /^(?:ان|انه|اني|انك|انها|انهم)$/;

/**
 * Where a new part may begin: after a comma or a full stop, at a joining
 * word ("and", "then", «ثم»), or at a word the message joined with «و».
 * Only a place to look: a part is cut there when what follows is known to
 * stand alone (`standsAlone`), never for the mark's sake.
 */
function breaksOf(said: string[]): boolean[] {
  return said.map((word, i) => i > 0 && (CLAUSE_END.test(said[i - 1]!) || JOIN_WORD.test(normalize(word)) || joinsWithAnd(word)));
}

/**
 * The model's plan as the parts of `words`, in the order said, or null
 * when it is not one. The model's parts are put back where their words
 * stand, and then put right by rules that are seldom wrong:
 *
 * - What it left out of every part is never dropped. Left-out words that
 *   stand alone as one thing ("…and tell me a joke") are a part of their
 *   own; the rest go with the part they were said beside.
 * - What it ran together is taken apart: a part that holds a second thing
 *   known to stand alone ("find my contract, and remind me what the notice
 *   period is"; a search, "make a PDF of it and a presentation") is cut
 *   there. A fact to remember is never cut, and a website with what to look
 *   for on it stays one.
 * - What it cut in the middle of a clause is put together again: «احفظ لي»
 *   and «رقم الملف ٤٤٥٥» with the «ان» it left out between them are one fact.
 *
 * So the parts together always hold every word that was said.
 */
export function readPlan(text: string, words: string): Step[] | null {
  const said = wordsOf(words);
  if (said.length === 0) return null;
  const parts = partsOf(text, said);
  if (!parts) return null;
  const breaks = breaksOf(said);
  const clause = (from: number, to: number, cut = false) => {
    const own = said.slice(from, to).join(' ').replace(TRAILING_JOIN, '').replace(LEADING_JOIN, '').trim();
    return cut && own.startsWith('و') ? own.slice(1) : own;
  };
  /** The runs of `at..end` that each begin where a part may. */
  const runs = (at: number, end: number) => {
    const cuts = [at];
    for (let i = at + 1; i < end; i++) if (breaks[i]) cuts.push(i);
    return cuts.map((from, k) => ({ at: from, end: cuts[k + 1] ?? end }));
  };

  // 1. The whole message, in order: the model's parts and, between them, what it left out.
  const pieces: Piece[] = [];
  let reached = 0;
  for (const part of parts) {
    if (part.at > reached) pieces.push({ at: reached, end: part.at, kind: null });
    // A few words called a question that ask nothing ("you know", «يعني») are no part: they go with the one beside them.
    pieces.push(part.kind === 'answer' && saysNothing(clause(part.at, part.end, part.bare)) ? { at: part.at, end: part.end, kind: null } : part);
    reached = part.end;
  }
  if (reached < said.length) pieces.push({ at: reached, end: said.length, kind: null });

  // 1b. Parts split in the middle of a clause are one: the model stopped on the joining word, began with it, or
  // left it out («احفظ لي» + «ان» + «رقم الملف ٤٤٥٥»; "remind me" + "to" + "call the bank").
  // «…ان» joins anything; "…to" and "…that" only what begins as a reminder, since "who do I send it to" ends there.
  const glue = (at: number, before: Piece) => {
    if (at >= said.length || CLAUSE_END.test(said[at]!)) return false;
    const word = normalize(said[at]!);
    return GLUE_AR.test(word) || (GLUE_EN.test(word) && STARTS_REMEMBER.test(plainOf(clause(before.at, before.end, before.bare))));
  };
  const joinInto = (here: Piece, after: Piece): Piece =>
    here.kind !== null ? { ...here, end: after.end } : { ...after, at: here.at, bare: joinsWithAnd(said[here.at]!) };
  for (let i = 0; i + 1 < pieces.length; ) {
    const here = pieces[i]!;
    const after = pieces[i + 1]!;
    const beyond = pieces[i + 2];
    const between = Array.from({ length: after.end - after.at }, (_, k) => after.at + k);
    const onlyGlue = after.kind === null && between.length <= 2 && between.every((at) => glue(at, here));
    if (onlyGlue && beyond && here.kind !== null && !breaks[after.at] && !breaks[beyond.at]) {
      pieces.splice(i, 3, { ...here, end: beyond.end });
    } else if (!breaks[after.at] && (glue(here.end - 1, here) || (here.kind !== null && GLUE_AR.test(normalize(said[after.at]!))))) {
      pieces.splice(i, 2, joinInto(here, after));
    } else i += 1;
  }

  // 2. Each part taken apart where it holds a second thing; what was left out looked at run by run.
  const cutUp: Piece[] = [];
  /** Whether there is an answer or a search before this point to make a file from. */
  const sourced = (more: readonly Piece[] = []) => [...cutUp, ...more].some((one) => one.kind === 'web' || one.kind === 'answer');
  for (const piece of pieces) {
    const inside = runs(piece.at, piece.end);
    if (piece.kind === null) {
      // A run that stands alone begins a part of its own, and takes the runs after it that do not.
      const made: Piece[] = [];
      for (const run of inside) {
        const own = clause(run.at, run.end);
        if (!own) continue;
        const open = made[made.length - 1];
        const before = open?.kind ?? cutUp[cutUp.length - 1]?.kind ?? null;
        let found = seenIn(own, sourced(made), run.at > 0);
        if (found?.seen.kind === 'file' && !makesFileHere(own, before)) found = null;
        if (found) made.push({ ...run, ...found.seen, bare: found.bare });
        else if (open) open.end = run.end;
        else made.push({ ...run, kind: null });
      }
      // Words no rule knows that end as a question are one.
      const only = made[0];
      if (made.length === 1 && only && only.kind === null && /[?؟]$/u.test(clause(only.at, only.end))) only.kind = 'answer';
      cutUp.push(...made);
      continue;
    }
    const whole = clause(piece.at, piece.end, piece.bare);
    // A fact is kept as it was said, whatever it mentions; a website and what to look for there are one thing.
    const sealed = piece.kind === 'do' && siteAsked(whole) !== null;
    if (inside.length === 1 || sealed) {
      cutUp.push(piece);
      continue;
    }
    // A list of commands the model called one thing: its first run is a quick tool's command.
    const head = clause(inside[0]!.at, inside[0]!.end, piece.bare);
    const first = piece.kind === 'answer' && !asks(head) ? toolCommand(head) : null;
    let open: Piece = first ? { ...piece, end: inside[0]!.end, kind: 'tool', tool: first } : { ...piece, end: inside[0]!.end };
    const commands = piece.kind === 'tool' || piece.kind === 'do' || piece.kind === 'file' || first !== null;
    /** Whether a part has been cut off already: what stands alone after it cannot belong to the first. */
    let cutOnce = false;
    for (const run of inside.slice(1)) {
      const own = clause(run.at, run.end);
      // What a file can be made from: an answer or a search before, or this part's own words being one ("summarise this and save it as a PDF").
      const openWords = clause(open.at, open.end, open.bare);
      const openIs = open.kind === 'web' || open.kind === 'answer' ? open.kind : (standsAlone(openWords, false)?.kind ?? null);
      const had = sourced() || openIs === 'web' || openIs === 'answer';
      let found = own ? seenIn(own, had, true) : null;
      if (found?.seen.kind === 'file' && !makesFileHere(own, open.kind)) found = null;
      // The file's kind said after the file itself ("put it in a file, Word", «في ملف وورد») is the same file.
      if (found?.seen.kind === 'file' && open.kind === 'file' && ONLY_A_FILE.test(plainOf(own)) && (open.file === found.seen.file || fileNamed(openWords) === null)) {
        open = { ...open, end: run.end, file: found.seen.file };
        continue;
      }
      const seen = found?.seen;
      // Two things are cut apart only when each is one by itself: «طيب اسمع، صغّر الملف» is one thing with
      // a few words in front, and the model's own reading of it stands.
      const stands = cutOnce || isAThing(clause(open.at, open.end, open.bare), sourced());
      const cut =
        seen !== undefined &&
        stands &&
        (cutOnce ||
          // A file to make is cut from anything; a fact to keep from anything but a fact.
          seen.kind === 'file' ||
          (seen.kind === 'remember' && piece.kind !== 'remember') ||
          // A question after a fact or a command is its own; inside a question or a search it is part of it.
          (seen.kind === 'answer' && (piece.kind === 'remember' || commands)) ||
          // Commands are cut from commands only.
          ((seen.kind === 'tool' || seen.kind === 'do' || seen.kind === 'web') && commands));
      if (cut && seen) {
        cutUp.push(open);
        open = { ...run, ...seen, bare: found!.bare };
        cutOnce = true;
      } else {
        open = { ...open, end: run.end };
      }
    }
    cutUp.push(open);
  }

  // 3. Left-out words no rule knows go with the part beside them: the one they run into, else the one before.
  const whole: Piece[] = [];
  /** Where left-out words that lead into the next part begin, or -1. */
  let leadAt = -1;
  cutUp.forEach((piece, i) => {
    if (piece.kind !== null) {
      whole.push(leadAt >= 0 ? { ...piece, at: leadAt, bare: false } : piece);
      leadAt = -1;
      return;
    }
    if (leadAt >= 0) return;
    const before = whole[whole.length - 1];
    const after = cutUp.slice(i + 1).find((one) => one.kind !== null);
    // No comma and no joining word before what follows: these words lead into it.
    const runsOn = after !== undefined && after.at === piece.end && !breaks[piece.end];
    if (before && !(runsOn && breaks[piece.at])) before.end = piece.end;
    else leadAt = piece.at;
  });
  const last = whole[whole.length - 1];
  if (!last) return null;
  if (leadAt >= 0) last.end = said.length;

  // 4. A website and what to look for there are one thing, also when the model made them two.
  for (let i = 0; i + 1 < whole.length; ) {
    const site = whole[i]!;
    const after = whole[i + 1]!;
    const there = clause(after.at, after.end, after.bare);
    const joined =
      site.kind === 'do' &&
      after.at === site.end &&
      siteAsked(clause(site.at, site.end, site.bare)) !== null &&
      LOOKS_THERE.test(plainOf(there)) &&
      !STARTS_SEARCH.test(plainOf(there)) &&
      !asksToFind(there);
    if (joined) {
      site.end = after.end;
      whole.splice(i + 1, 1);
    } else i += 1;
  }

  const steps: Step[] = [];
  for (const piece of whole) {
    const own = clause(piece.at, piece.end, piece.bare);
    if (!own || piece.kind === null) continue;
    steps.push({ kind: piece.kind, words: own, ...(piece.tool ? { tool: piece.tool } : {}), ...(piece.file ? { file: piece.file } : {}) });
  }
  // More parts than a request holds: the rest stay with the last.
  if (steps.length > MOST_PARTS) {
    const rest = steps.splice(MOST_PARTS - 1);
    steps.push({ ...rest[0]!, words: rest.map((step) => step.words).join(' ') });
  }
  return steps.length ? steps : null;
}

/* ------------------------------------------------- a label borne out by the words */

/**
 * The steps with every label borne out by its own words. A quick tool the
 * words do not name, a "how do I…", a reminder nobody asked for, a search
 * with nothing live in it, a question that asks nothing: each goes where
 * its words say, and when they do not say, to the lane that reads one
 * request by itself ("do"), never to a tool. Twice the same tool is once.
 *
 * What a thing is, said before what to do with it ("this is a scanned
 * invoice", then "read the text in it"), goes with that. A statement by
 * itself asks for nothing: "this PDF has a password" never runs Protect.
 */
export function settle(steps: readonly Step[]): Step[] {
  // What a thing is, said as a part of its own before what to do with it, goes with that:
  // «هذي فاتورة مصورة» + «اقرا النص اللي فيها»; "this is my new number" + "remember it".
  const parts: Step[] = [];
  let stated = '';
  steps.forEach((step, i) => {
    const words = stated ? `${stated} ${step.words}` : step.words;
    if (i + 1 < steps.length && onlyStates(words)) {
      stated = words;
      return;
    }
    parts.push(stated ? { ...step, words } : step);
    stated = '';
  });
  const settled: Step[] = [];
  for (const step of parts) {
    const source = settled.some((one) => one.kind === 'web' || one.kind === 'answer');
    // A label put right may itself need putting right: a "search" with nothing live in it that asks where a file is.
    let next = step;
    for (let pass = 0; pass < 3; pass++) {
      const again = settleOne(next, source);
      if (again.kind === next.kind && again.tool === next.tool && again.file === next.file) break;
      next = again;
    }
    const last = settled[settled.length - 1];
    if (last && last.kind === 'tool' && next.kind === 'tool' && last.tool === next.tool) continue;
    settled.push(next);
  }
  return settled;
}

/** One step with its label borne out by its words; `source`: an answer or a search stands before it. */
function settleOne(step: Step, source: boolean): Step {
  const { words } = step;
  const said = plainOf(words);
  const inWords = asks(words) || TEXT_TASK.test(said);
  if (step.kind === 'tool' && step.tool) {
    const named = toolsNamed(words);
    if (asks(words)) return { kind: 'answer', words };
    const tool = named.includes(step.tool) ? step.tool : named.length === 1 ? named[0]! : null;
    if (tool) {
      // "This PDF has a password" says what the file has already: nothing is asked, and nothing is added to it.
      const adds = tool === 'protect' || (ADDS as readonly AskTool[]).includes(tool);
      if (adds && onlyStates(words)) return { kind: 'answer', words };
      return tool === step.tool ? step : { kind: 'tool', words, tool };
    }
    // No tool is named: what the words are by themselves, when a rule knows («احفظ لي ان…» is a fact to keep).
    const seen = seenIn(words, source)?.seen;
    if (seen && seen.kind !== 'tool') return { kind: seen.kind, words, ...(seen.file ? { file: seen.file } : {}) };
    // Words that go on from an earlier conversation are answered from what is remembered.
    return { kind: TEXT_TASK.test(said) || refersBack(words) ? 'answer' : 'do', words };
  }
  if (step.kind === 'answer') {
    if (asksToBeReminded(words)) return { kind: 'remember', words };
    if (asksToFind(words)) return { kind: 'do', words };
    if (!inWords && !refersBack(words)) {
      // Not a question: what the words are by themselves, when a rule knows («ذكرني آخذ الجاكيت» is a reminder).
      const seen = seenIn(words, source)?.seen;
      if (seen && seen.kind !== 'answer') return { kind: seen.kind, words, ...(seen.tool ? { tool: seen.tool } : {}), ...(seen.file ? { file: seen.file } : {}) };
      // "I need the thing that makes the PDF smaller", «ابغى اللي يخلي الصفحات صور»: a tool wanted by what it does.
      const named = toolsNamed(words);
      if (named.length === 1 && WANTS.test(normalize(words))) return { kind: 'tool', words, tool: named[0]! };
      // "This PDF has a password, I know it, just remove it please": what the thing is, then a quick tool's command.
      const after = toolAfterStating(words);
      if (after) return { kind: 'tool', words, tool: after };
      if (STARTS_DOING.test(said)) return { kind: 'do', words };
    }
    return step;
  }
  if (step.kind === 'remember') return asksToRemember(words) ? step : { kind: inWords ? 'answer' : 'do', words };
  if (step.kind === 'web') return needsWeb(words) ? step : { kind: 'answer', words };
  if (step.kind === 'file') {
    const named = fileNamed(words);
    if (named) return { ...step, file: named };
    return A_FILE.test(normalize(words)) ? step : { kind: inWords ? 'answer' : 'do', words };
  }
  if (step.kind === 'do') {
    // "Remind me to…", «واحفظ لي ان…»: kept for later, whatever it was called.
    if (asksToBeReminded(words) || (asksToRemember(words) && STARTS_REMEMBER.test(said))) return { kind: 'remember', words };
    const file = source ? fileAsked(words) : null;
    if (file) return { kind: 'file', words, file };
    // A plain question is answered with the others, at the end; "where is my file" is found.
    const command = STARTS_DOING.test(said) || siteAsked(words) !== null || asksToFind(words);
    if (asks(words) && !command) return { kind: 'answer', words };
    // «احم الملف», "protect the file": a quick tool's own command is that tool, whatever it was called.
    // Into a PDF names the file by its kind: «نبي الوورد بي دي اف قبل الاجتماع».
    const commanded = settingAsked(words) === null && siteAsked(words) === null ? toolCommand(words) : null;
    const tool = commanded === 'topdf' || ABOUT_A_FILE.test(normalize(words)) ? commanded : null;
    if (tool) return { kind: 'tool', words, tool };
    const after = settingAsked(words) === null && siteAsked(words) === null ? toolAfterStating(words) : null;
    if (after) return { kind: 'tool', words, tool: after };
    // "Summarise this in five points", «لخص لي العقد»: made of words, so answered in words.
    if (TEXT_TASK.test(said.split(' ').slice(0, 2).join(' '))) return { kind: 'answer', words };
    // "The thing we talked about yesterday, go on with it": answered from what is remembered.
    if (refersBack(words) && !command && !STARTS_TOOL.test(said) && settingAsked(words) === null) return { kind: 'answer', words };
  }
  return step;
}

// "I want…", "I need…", «ابغى…», «ابي…»: something wanted.
const WANTS = /\b(?:i (?:want|need|would like|d like|am looking for|m looking for)|give me|get me)\b|(?:^| )(?:ابغي|ابغا|ابي|اريد|ودي|احتاج|محتاج|عطني|اعطني)(?= |$)/;

/* ---------------------------------------------------------------- the order */

// "…about solar energy", «…عن الطاقة الشمسية»: a file with a subject is written, not converted.
const HAS_SUBJECT = /\b(?:about|regarding|explaining|describing|listing|comparing)\b|(?:^| )(?:عن|يشرح|تشرح|يوضح|يقارن)(?= )/;

/** The file a quick tool would make, when it is asked of an answer and not of a PDF. */
const TOOL_FILE: Partial<Record<AskTool, FileType>> = { word: 'word', excel: 'excel', powerpoint: 'powerpoint', topdf: 'pdf' };

/**
 * The steps in the order they are done.
 *
 * What is quick and leaves nothing to read goes first, as said: tools,
 * things to remember, things to do. Then each search with the files made
 * from it. The questions come last, answered together in one answer that
 * sees what the other steps did, with the files made from that answer
 * after it. So the island ends on what there is to read, and nothing waits
 * behind it.
 *
 * `files` is how many files are selected: "put it in Excel" after a search
 * with none selected is a file to make, not the PDF-to-Excel tool.
 */
export function arrange(steps: readonly Step[], files: number): Step[] {
  // A file is made from the search or the answer said before it.
  const sourced: { step: Step; source: number | null }[] = [];
  let source: number | null = null;
  steps.forEach((step) => {
    let now = step;
    const asFile = step.kind === 'tool' && step.tool ? TOOL_FILE[step.tool] : undefined;
    if (asFile && source !== null && files === 0) now = { kind: 'file', words: step.words, file: asFile };
    // The other way round: with files selected and nothing written or searched before, "turn it into Excel" converts them.
    if (now.kind === 'file' && source === null && files > 0 && !HAS_SUBJECT.test(normalize(now.words))) {
      const tool = toolCommand(now.words);
      if (tool && TOOL_FILE[tool] === now.file) now = { kind: 'tool', words: now.words, tool };
    }
    if (now.kind === 'file' && source === null) {
      // Nothing to make it from yet: a presentation asks its own questions; any other file is made from an answer written for it.
      if (now.file === 'powerpoint') now = { kind: 'do', words: now.words };
      else {
        sourced.push({ step: { kind: 'answer', words: now.words }, source: null });
        source = sourced.length - 1;
      }
    }
    sourced.push({ step: now, source: now.kind === 'file' ? source : null });
    if (now.kind === 'web' || now.kind === 'answer') source = sourced.length - 1;
  });
  const quick = sourced.filter((one) => one.step.kind === 'tool' || one.step.kind === 'remember' || one.step.kind === 'do').map((one) => one.step);
  const searched: Step[] = [];
  sourced.forEach((one, i) => {
    if (one.step.kind !== 'web') return;
    searched.push(one.step, ...sourced.filter((file) => file.step.kind === 'file' && file.source === i).map((file) => file.step));
  });
  const questions = sourced.filter((one) => one.step.kind === 'answer');
  const answered: Step[] = [];
  if (questions.length) {
    answered.push({ kind: 'answer', words: questions.map((one) => one.step.words).join('\n') });
    sourced.forEach((one) => {
      if (one.step.kind === 'file' && one.source !== null && sourced[one.source]!.step.kind === 'answer') answered.push(one.step);
    });
  }
  return [...quick, ...searched, ...answered];
}

// A joining word between two things: "and", "then", "also", «و…», «وبعدين», «ثم», «كمان».
const JOINS_EN = /\b(?:and|then|also|plus|after that|afterwards|as well)\b/;
const JOINS_AR = /(?:^| )(?:و(?=[^ ]{2,})|ثم|بعدين|وبعدين|بعدها|كمان|وكمان|بعد كذا|بعدكذا|زياده علي)(?= |[^ ])/u;

/**
 * Whether `words` may hold more than one request: a joining word, a second
 * sentence, or a question with more after it. Such a message is planned
 * before any word rule can take all of it for itself; a single plain
 * command goes the way it always has, at once.
 */
export function mightHoldSeveral(words: string): boolean {
  const said = words.trim();
  if (said.length < 12) return false;
  // Two sentences or a question with more after it.
  if (/[?؟.!،,;؛]\s*\S.{6,}/u.test(said)) return true;
  const plain = normalize(said);
  return JOINS_EN.test(plain) || JOINS_AR.test(plain);
}
