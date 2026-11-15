import type { FileType, StepKind } from './agent';
import type { AskTool } from './plan';

/**
 * Ask ZOOD's exam: real requests, as people say them in Arabic and English,
 * each with what must come out of it. Every change to the planner, its
 * rules or its model is scored against these before it ships
 * (`exam.test.ts`), so a fix can no longer slide back unseen.
 *
 * `want` is the request as the steps Ask ZOOD will do, in the order it does
 * them (quick things, then searches with their files, then one answer to
 * every question). More than one list is given where two readings are both
 * right.
 */

/** One step that must come out. */
export interface Want {
  /** The step's kind, or the kinds that are equally right. */
  kind: StepKind | readonly StepKind[];
  /** For a tool or a file step: which. */
  tool?: AskTool;
  file?: FileType;
  /** Words the step's own words must hold. */
  has?: readonly string[];
  /** Words it must not hold: they belong to another step. */
  no?: readonly string[];
}

export interface ExamCase {
  id: string;
  /** What the person said. */
  words: string;
  /** How many files are selected (default 0). */
  files?: number;
  want: readonly (readonly Want[])[];
}

const answer: Want = { kind: 'answer' };
const tool = (name: AskTool): Want => ({ kind: 'tool', tool: name });
const file = (type: FileType): Want => ({ kind: 'file', file: type });
const step = (kind: Want['kind'], has: readonly string[] = [], no: readonly string[] = []): Want => ({ kind, has, no });

export const EXAM: readonly ExamCase[] = [
  // ------------------------------------------------------------------ English
  { id: 'en-capital-compress', words: "what's the capital of Japan and how do I compress this PDF", files: 1, want: [[step('answer', ['capital', 'compress'])]] },
  { id: 'en-dark-summary', words: 'turn on dark mode and then summarise this document', files: 1, want: [[step('do', ['dark mode'], ['summarise']), step(['answer', 'do'], ['summarise'])]] },
  { id: 'en-compress-word', words: 'compress these files and also convert them to word', files: 2, want: [[tool('compress'), tool('word')]] },
  { id: 'en-find-notice', words: 'find my lease contract, and remind me what the notice period usually is in Saudi', want: [[step('do', ['lease contract'], ['notice']), step('answer', ['notice period'])]] },
  { id: 'en-messy-smaller', words: 'um so like I need, uh, the thing where you make the PDF smaller, you know', files: 1, want: [[tool('compress')]] },
  { id: 'en-web-excel', words: 'search the web for the price of the iPhone 17 in Saudi and put it in Excel', want: [[step('web', ['iPhone 17']), file('excel')]] },
  { id: 'en-reply-math', words: "write a reply saying I'm busy Thursday, and also what's 15% of 2400", want: [[step('do', ['reply'], ['15%']), step('answer', ['15%'])]] },
  { id: 'en-amazon', words: 'go to amazon.sa and look for a laptop bag', want: [[step('do', ['amazon.sa', 'laptop bag'])]] },
  { id: 'en-explain-sign', words: 'explain what this screen is and tell me how to sign it', files: 1, want: [[step('answer', ['screen', 'sign'])], [step('do', ['screen']), step('answer', ['sign'])]] },
  { id: 'en-yesterday', words: 'what did we decide yesterday about the budget?', want: [[answer]] },
  { id: 'en-remember', words: 'remember that my manager is Khalid and our office is in Riyadh, then write him an email asking for Sunday off', want: [[step('remember', ['Khalid', 'Riyadh'], ['email']), step('do', ['email'])]] },
  {
    id: 'en-three',
    words: "open settings, make the voice a man's voice, and tell me a joke",
    want: [
      [step('do', ['voice']), step('answer', ['joke'])],
      [step('do', ['settings'], ['voice']), step('do', ['voice'], ['joke']), step('answer', ['joke'])],
    ],
  },
  { id: 'en-mixed-lang', words: 'combine these and then protect it with a password, وبعدين قل لي وش سويت', files: 2, want: [[tool('combine'), tool('protect'), step('answer', ['وش سويت'])]] },
  { id: 'en-research-pdf-deck', words: 'research the best CRM systems for a small real estate company, make a PDF of it and a presentation', want: [[step('web', ['CRM']), file('pdf'), file('powerpoint')]] },
  { id: 'en-four', words: 'compress this, add page numbers, then protect it with a password and tell me how big the file is now', files: 1, want: [[tool('compress'), tool('numbers'), tool('protect'), step('answer', ['how big'])]] },
  { id: 'en-single-q', words: 'what is the difference between a PDF and a Word document', want: [[answer]] },
  { id: 'en-single-find', words: 'find the lease contract and the invoice from October', want: [[step('do', ['lease contract', 'invoice'])]] },
  { id: 'en-single-cmd', words: 'rotate it', files: 1, want: [[tool('rotate')]] },
  {
    id: 'en-ramble',
    words: 'okay so first I want you to um make this file smaller because I need to email it and then after that can you also tell me what should I write in the email to the client about the delay',
    files: 1,
    want: [[tool('compress'), step('answer', ['client'])]],
  },
  { id: 'en-howto', words: 'how do I add a signature to a PDF', files: 1, want: [[answer]] },
  { id: 'en-setting-two', words: 'switch the language to Arabic and make the theme blue', want: [[step('do', ['language'], ['theme']), step('do', ['theme'], ['language'])]] },
  { id: 'en-translate-save', words: 'translate this page to Arabic and save it as a Word file', want: [[step('answer', ['translate']), file('word')]] },
  { id: 'en-remind', words: 'remind me to call the bank tomorrow at ten and open my email', want: [[step('remember', ['bank'], ['open my email']), step('do', ['email'])]] },
  { id: 'en-weather-joke', words: "what's the weather in Riyadh today and tell me a joke", want: [[step('web', ['weather'], ['joke']), step('answer', ['joke'])]] },
  {
    id: 'en-research-best',
    words: 'search the web for three laptops under 3000 riyals, compare them, put them in an Excel sheet and tell me which is the best deal',
    // The sheet is made from the search or from the comparison written after it: either holds the laptops.
    want: [
      [step('web', ['laptops']), file('excel'), step('answer', ['best deal'])],
      [step('web', ['laptops']), step('answer', ['best deal']), file('excel')],
      [step('web', ['laptops', 'best deal']), file('excel')],
    ],
  },
  { id: 'en-books', words: 'search and download books about gardening and how to live off grid into the library', want: [[step(['web', 'do'], ['gardening', 'off grid'])]] },
  { id: 'en-wikipedia', words: 'download Wikipedia into the library', want: [[step(['do', 'web', 'answer'], ['Wikipedia'])]] },
  { id: 'en-organise-library', words: 'organise my library by topic and tell me how many files I have', want: [[step('do', ['organise'], ['how many']), step('answer', ['how many'])]] },
  { id: 'en-screenshot', words: 'take a screenshot and tell me what this error means', want: [[step('answer', ['error'])], [step('do', ['screenshot']), step('answer', ['error'])]] },
  {
    id: 'en-email-three',
    words: 'summarise this email, draft a reply saying yes, and remind me to follow up on Thursday',
    want: [[step('do', ['reply'], ['summarise', 'Thursday']), step('remember', ['Thursday'], ['reply']), step('answer', ['summarise'], ['Thursday'])]],
  },
  { id: 'en-polite', words: 'can you compress this and then send it to Ahmed by email?', files: 1, want: [[tool('compress'), step('do', ['Ahmed'])]] },
  {
    id: 'en-negative',
    words: 'turn on dark mode and make the font smaller',
    files: 1,
    want: [[step('do', ['dark mode'], ['font']), step('do', ['font'])], [step('do', ['dark mode', 'font'])]],
  },
  // ------------------------------------------------------------------- Arabic
  { id: 'ar-compress-word', words: 'صغر الملف وبعدين حوله وورد', files: 1, want: [[tool('compress'), tool('word')]] },
  { id: 'ar-japan', words: 'وش عاصمة اليابان؟ وكم فرق الساعة بينا وبينهم؟', want: [[step('answer', ['عاصمة', 'فرق الساعة'])]] },
  { id: 'ar-dark-summary', words: 'شغل الوضع الليلي ولخص لي الملف', files: 1, want: [[step('do', ['الوضع الليلي'], ['لخص']), step(['answer', 'do'], ['لخص'])]] },
  { id: 'ar-find-ends', words: 'دور لي عقد الإيجار وقل لي متى ينتهي', want: [[step('do', ['عقد الإيجار'], ['ينتهي']), step('answer', ['ينتهي'])]] },
  { id: 'ar-web-table', words: 'ابحث في النت عن أفضل لابتوب للمحاسبين وحطه في جدول اكسل', want: [[step('web', ['لابتوب']), file('excel')]] },
  { id: 'ar-reply-remind', words: 'اكتب رد إني موافق على الاجتماع، وذكرني أجهز العرض', want: [[step('do', ['رد'], ['ذكرني']), step('remember', ['العرض'])]] },
  { id: 'ar-sign-protect', words: 'ابي اعرف كيف اوقع الملف وكيف احميه بكلمة سر', files: 1, want: [[step('answer', ['اوقع', 'احميه'])]] },
  { id: 'ar-yesterday', words: 'الشي اللي تكلمنا عنه أمس عن الميزانية، كمله', want: [[answer]] },
  { id: 'ar-voice', words: 'افتح الإعدادات وغير الصوت لصوت رجل', want: [[step('do', ['الصوت'])], [step('do', ['الإعدادات'], ['الصوت']), step('do', ['الصوت'])]] },
  { id: 'ar-translate-reply', words: 'ترجم هذا الإيميل للإنجليزي ورد عليه بأدب', want: [[step('do', ['رد'], ['ترجم']), step('answer', ['ترجم'], ['بأدب'])]] },
  { id: 'ar-messy', words: 'اممم ابغى الشي ذاك اللي يخلي الصفحات صور', files: 1, want: [[tool('images')]] },
  { id: 'ar-noon', words: 'افتح موقع نون ودور على شاحن ايفون', want: [[step('do', ['نون', 'شاحن'])]] },
  { id: 'ar-deck', words: 'سو لي عرض بوربوينت عن خطة التسويق للربع الجاي', want: [[step('do', ['خطة التسويق'])]] },
  { id: 'ar-research-chain', words: 'ابحث لي عن أفضل أنظمة إدارة العقارات، وسوّ لي ملف PDF فيه النتائج وبعدين عرض بوربوينت', want: [[step('web', ['إدارة العقارات']), file('pdf'), file('powerpoint')]] },
  { id: 'ar-four', words: 'ادمج الملفات ورقم الصفحات وحط عليها علامة مائية وبعدين قل لي كم صفحة صارت', files: 3, want: [[tool('combine'), tool('numbers'), tool('watermark'), step('answer', ['كم صفحة'])]] },
  { id: 'ar-single-q', words: 'وش الفرق بين الإيجار والتمليك', want: [[answer]] },
  { id: 'ar-single-find', words: 'وين ملف وثيقة التأمين', want: [[step('do', ['وثيقة التأمين'])]] },
  {
    id: 'ar-ramble',
    words: 'طيب اسمع، أول شي ابيك تصغر لي هالملف لأني بارسله بالإيميل، وبعدها يعني لو تقول لي وش أكتب للعميل عن التأخير',
    files: 1,
    want: [[tool('compress'), step('answer', ['للعميل'])]],
  },
  { id: 'ar-remember-q', words: 'تذكر إن مديري اسمه خالد ورقم المكتب 204، وكم يوم باقي على نهاية السنة؟', want: [[step('remember', ['خالد', '204'], ['نهاية السنة']), step('answer', ['نهاية السنة'])]] },
  { id: 'ar-setting-web', words: 'كبر الخط وابحث لي عن سعر الذهب اليوم', want: [[step('do', ['الخط'], ['الذهب']), step('web', ['الذهب'])]] },
  { id: 'ar-single-tool', words: 'احمه بكلمة سر', files: 1, want: [[tool('protect')]] },
  { id: 'ar-weather-remind', words: 'وش الطقس بكرة في الرياض وذكرني آخذ الجاكيت', want: [[step('remember', ['الجاكيت'], ['الطقس']), step('web', ['الطقس'], ['الجاكيت'])]] },
  {
    id: 'ar-research-best',
    words: 'ابحث في النت عن ثلاث لابتوبات بأقل من 3000 ريال وقارن بينهم وحطهم في جدول اكسل وقل لي أي واحد أفضل صفقة',
    want: [
      [step('web', ['لابتوبات']), file('excel'), step('answer', ['أفضل صفقة'])],
      [step('web', ['لابتوبات']), step('answer', ['أفضل صفقة']), file('excel')],
      [step('web', ['لابتوبات', 'أفضل صفقة']), file('excel')],
    ],
  },
  { id: 'ar-three-q', words: 'وش أفضل وقت أزور فيه اليابان؟ وكم تكلف الرحلة تقريبا؟ وهل أحتاج فيزا؟', want: [[step('answer', ['أفضل وقت', 'فيزا'])], [step('web', ['تكلف']), step('answer', ['أفضل وقت', 'فيزا'])]] },
  { id: 'ar-memory', words: 'تذكر إن موعد التسليم يوم الخميس وذكرني وش قلنا عن الميزانية أمس', want: [[step('remember', ['الخميس'], ['الميزانية']), step('answer', ['الميزانية'])]] },
  {
    id: 'ar-negative',
    words: 'دور لي عقد الإيجار واضغط على زر الطباعة',
    files: 1,
    want: [[step('do', ['عقد الإيجار'], ['الطباعة']), step('do', ['الطباعة'])], [step('do', ['عقد الإيجار', 'الطباعة'])]],
  },

  // ---------------------------------------------------------------- held out
  // Written on 2026-11-15 after the rules had been put right on the requests above, and run on the real
  // models before anyone looked at what they made of them: the score on these says how the planner does
  // on requests it was never shaped on. New requests are added the same way: written first, run, then read.
  { id: 'h-en-shrink-email', words: 'shrink this pdf then email it to my boss', files: 1, want: [[tool('compress'), step('do', ['boss'])]] },
  { id: 'h-en-screen-reply', words: "what's on my screen right now and what should I reply", want: [[step('answer', ['screen', 'reply'])]] },
  {
    id: 'h-en-three-settings',
    words: 'set the app language to English, turn off talk back and tell me the shortcut for search',
    want: [[step('do', ['language'], ['talk back']), step('do', ['talk back'], ['shortcut']), step('answer', ['shortcut'])]],
  },
  { id: 'h-en-population-word', words: 'look up the population of Riyadh online and write it in a Word file', want: [[step('web', ['population']), file('word')]] },
  { id: 'h-en-merge-number', words: 'hey zood please merge these two pdfs and number the pages', files: 2, want: [[tool('combine'), tool('numbers')]] },
  { id: 'h-en-iqama', words: 'remember my iqama number is 2345678901', want: [[step('remember', ['2345678901'])]] },
  { id: 'h-en-notary-topdf', words: 'can you tell me what a notary is, and also convert this to pdf', files: 1, want: [[tool('topdf'), step('answer', ['notary'])]] },
  { id: 'h-en-youtube', words: 'open youtube', want: [[step('do', ['youtube'])]] },
  { id: 'h-en-summary-pdf', words: 'summarize this contract in five points and save it as pdf', want: [[step('answer', ['summarize']), file('pdf')]] },
  { id: 'h-en-pages-pictures', words: 'I need the pages of this file as pictures', files: 1, want: [[tool('images')]] },
  { id: 'h-en-meeting-math', words: "don't forget that the meeting moved to Monday, and what's 20 percent of 850?", want: [[step('remember', ['Monday'], ['850']), step('answer', ['850'])]] },
  {
    id: 'h-en-research-deck',
    words: 'search the internet for the best project management tools, and make me a presentation about them',
    want: [[step('web', ['project management']), file('powerpoint')]],
  },
  { id: 'h-en-rotate-split', words: 'rotate the second page and then split the file', files: 1, want: [[tool('rotate'), tool('split')]] },
  { id: 'h-en-rain', words: 'is it going to rain in Jeddah tomorrow?', want: [[step('web', ['Jeddah'])]] },
  { id: 'h-en-explain-ten', words: "explain this paragraph to me like I'm ten", want: [[answer]] },
  { id: 'h-en-font-read', words: 'make the font bigger and read this page to me', want: [[step('do', ['font'], ['read']), step(['answer', 'do'], ['read'])]] },
  {
    id: 'h-en-watermark-protect-tell',
    words: "add a watermark that says draft, then protect the file, then tell me when it's done",
    files: 1,
    want: [[tool('watermark'), tool('protect'), step(['answer', 'do'], ['done'])]],
  },
  { id: 'h-en-where-policy', words: 'where did I save the insurance policy', want: [[step('do', ['insurance'])]] },
  {
    id: 'h-en-chairs-ramble',
    words: 'okay so um I want you to search the web for uh three good office chairs under a thousand riyals and uh compare them and then put the best one in an excel sheet you know',
    want: [
      [step('web', ['chairs']), file('excel')],
      [step('web', ['chairs']), file('excel'), step('answer', ['compare'])],
      [step('web', ['chairs']), step('answer', ['compare']), file('excel')],
    ],
  },
  {
    id: 'h-en-word-pages',
    words: 'so basically what I need is uh first convert this file to word and uh then also tell me how many pages it has',
    files: 1,
    want: [[tool('word'), step('answer', ['how many pages'])]],
  },
  { id: 'h-ar-word-send', words: 'حول هالملف لوورد وبعدين ارسله لمحمد', files: 1, want: [[tool('word'), step('do', ['لمحمد'])]] },
  { id: 'h-ar-murabaha-word', words: 'وش معنى كلمة عقد مرابحة؟ واكتبها لي في ملف وورد', want: [[step('answer', ['مرابحة']), file('word')]] },
  { id: 'h-ar-merge-number', words: 'يا زود ابيك تدمج لي الملفين وترقم الصفحات', files: 2, want: [[tool('combine'), tool('numbers')]] },
  { id: 'h-ar-iqama', words: 'تذكر إن رقم إقامتي 2345678901', want: [[step('remember', ['2345678901'])]] },
  { id: 'h-ar-tickets-table', words: 'دور في النت عن أسعار تذاكر الرياض جدة وحطها في جدول', want: [[step('web', ['تذاكر']), file('excel')]] },
  { id: 'h-ar-youtube', words: 'افتح يوتيوب', want: [[step('do', ['يوتيوب'])]] },
  { id: 'h-ar-summary-pdf', words: 'لخص لي هالعقد في خمس نقاط واحفظه بي دي اف', want: [[step('answer', ['لخص']), file('pdf')]] },
  { id: 'h-ar-meeting-math', words: 'لا تنسى إن الاجتماع صار يوم الاثنين، وكم يطلع عشرين بالمية من 850؟', want: [[step('remember', ['الاثنين'], ['850']), step('answer', ['850'])]] },
  { id: 'h-ar-font-read', words: 'كبر الخط شوي واقرا لي الصفحة', want: [[step('do', ['الخط'], ['الصفحة']), step(['answer', 'do'], ['الصفحة'])]] },
  { id: 'h-ar-unlock', words: 'ابغى اللي يشيل كلمة السر من الملف', files: 1, want: [[tool('unlock')]] },
  { id: 'h-ar-rain', words: 'بيمطر في جدة بكرة؟', want: [[step('web', ['جدة'])]] },
  { id: 'h-ar-where-policy', words: 'وين حفظت وثيقة التأمين؟', want: [[step('do', ['التأمين'])]] },
  { id: 'h-ar-explain-ten', words: 'اشرح لي هالفقرة كأني عمري عشر سنين', want: [[answer]] },
  {
    id: 'h-ar-watermark-protect-tell',
    words: 'حط علامة مائية مكتوب فيها مسودة وبعدين احم الملف وقل لي لما تخلص',
    files: 1,
    want: [[tool('watermark'), tool('protect'), step(['answer', 'do'], ['تخلص'])]],
  },
  { id: 'h-ar-research-deck', words: 'ابحث لي عن أفضل برامج إدارة المشاريع وسو لي عرض عنها', want: [[step('web', ['إدارة المشاريع']), file('powerpoint')]] },
  { id: 'h-ar-screen-settings', words: 'عطني ملخص عن اللي في الشاشة وبعدين افتح الإعدادات', want: [[step('do', ['الإعدادات'], ['الشاشة']), step('answer', ['الشاشة'])]] },
  {
    id: 'h-ar-chairs-ramble',
    words: 'طيب يعني ابيك تدور لي في النت عن ثلاث كراسي مكتب زينة بأقل من ألف ريال وتقارن بينها وبعدين تحط أحسن واحد في جدول اكسل',
    want: [
      [step('web', ['كراسي']), file('excel')],
      [step('web', ['كراسي']), file('excel'), step('answer', ['تقارن'])],
      [step('web', ['كراسي']), step('answer', ['تقارن']), file('excel')],
    ],
  },
  {
    id: 'h-ar-word-pages',
    words: 'يعني اللي ابيه أول شي تحول الملف وورد وبعدها تقول لي كم صفحة فيه',
    files: 1,
    want: [[tool('word'), step('answer', ['كم صفحة'])]],
  },

  // ------------------------------------------------------- held out, second set
  // Written on 2026-11-15 after what the first held-out set showed had been put right, and run once on the
  // real models before anyone read the result: whether those fixes hold on requests never seen.
  { id: 'g-en-ocr-excel', words: 'this is a scanned invoice, read the text in it and then turn it into excel', files: 1, want: [[tool('ocr'), tool('excel')]] },
  { id: 'g-en-remind-open', words: 'remind me to call the bank at 3 and open my email', want: [[step('remember', ['bank'], ['email']), step('do', ['email'])]] },
  { id: 'g-en-weather-compress', words: "what's the weather in Dammam today? also compress this file", files: 1, want: [[tool('compress'), step('web', ['Dammam'])]] },
  { id: 'g-en-translate-word', words: 'translate this page into English and give it to me as a Word file', want: [[step('answer', ['translate']), file('word')]] },
  { id: 'g-en-extract-pages', words: 'take pages 2 to 5 out of this pdf', files: 1, want: [[tool('extract')]] },
  { id: 'g-en-joke-dark', words: 'tell me a joke and switch to dark mode', want: [[step('do', ['dark mode'], ['joke']), step('answer', ['joke'])]] },
  { id: 'g-en-howto-only', words: 'how can I merge two pdf files?', files: 2, want: [[answer]] },
  {
    id: 'g-en-compare-phones',
    words: 'compare the iPhone 17 and the Galaxy S26 prices online and tell me which is the better deal',
    want: [[step('web', ['iPhone', 'deal'])], [step('web', ['iPhone']), step('answer', ['deal'])]],
  },
  { id: 'g-en-sign-send', words: 'sign this contract and send it to the lawyer', files: 1, want: [[tool('sign'), step('do', ['lawyer'])]] },
  { id: 'g-en-ramble-unlock', words: 'ok so uh this pdf has a password and I forgot, I mean I know it, just remove it please', files: 1, want: [[tool('unlock')]] },
  {
    id: 'g-en-notes-pdf-ppt',
    words: 'explain the difference between a lease and a sale contract, save that as a pdf and also make slides from it',
    want: [[step('answer', ['difference']), file('pdf'), file('powerpoint')]],
  },
  { id: 'g-en-open-folder', words: 'open my downloads folder', want: [[step('do', ['downloads'])]] },
  { id: 'g-ar-ocr-word', words: 'هذي فاتورة مصورة اقرا النص اللي فيها وحولها وورد', files: 1, want: [[tool('ocr'), tool('word')]] },
  { id: 'g-ar-remind-open', words: 'ذكرني اكلم البنك الساعة ثلاث وافتح لي الايميل', want: [[step('remember', ['البنك'], ['الايميل']), step('do', ['الايميل'])]] },
  { id: 'g-ar-weather-compress', words: 'وش الجو في الدمام اليوم؟ وصغر لي هالملف', files: 1, want: [[tool('compress'), step('web', ['الدمام'])]] },
  { id: 'g-ar-translate-word', words: 'ترجم لي هالصفحة انجليزي وعطني اياها ملف وورد', want: [[step('answer', ['ترجم']), file('word')]] },
  { id: 'g-ar-extract-pages', words: 'طلع لي الصفحات من ٢ الى ٥ من هالملف', files: 1, want: [[tool('extract')]] },
  { id: 'g-ar-joke-dark', words: 'قل لي نكتة وشغل الوضع الليلي', want: [[step('do', ['الوضع الليلي'], ['نكتة']), step('answer', ['نكتة'])]] },
  { id: 'g-ar-howto-only', words: 'كيف ادمج ملفين بي دي اف؟', files: 2, want: [[answer]] },
  {
    id: 'g-ar-compare-phones',
    words: 'قارن لي اسعار ايفون 17 وجالكسي اس 26 في النت وقل لي ايهم احسن صفقة',
    want: [[step('web', ['ايفون', 'صفقة'])], [step('web', ['ايفون']), step('answer', ['صفقة'])]],
  },
  { id: 'g-ar-sign-send', words: 'وقع لي العقد وارسله للمحامي', files: 1, want: [[tool('sign'), step('do', ['للمحامي'])]] },
  {
    id: 'g-ar-three-mixed',
    words: 'صغر الملف وبعدين حط عليه رقم سري واحفظ لي ان رقم ملف العميل ٤٤٥٥',
    files: 1,
    want: [[tool('compress'), tool('protect'), step('remember', ['٤٤٥٥'])]],
  },
  {
    id: 'g-ar-notes-pdf-ppt',
    words: 'اشرح لي الفرق بين عقد الايجار وعقد البيع واحفظه بي دي اف وسو منه عرض بوربوينت',
    want: [[step('answer', ['الفرق']), file('pdf'), file('powerpoint')]],
  },
  { id: 'g-ar-open-folder', words: 'افتح لي مجلد التنزيلات', want: [[step('do', ['التنزيلات'])]] },
];
