import { toolCommand } from './agent';
import { aboutSize, writtenInIt } from './fileSize';
import { flat } from './flat';
import { ordersIt } from './orders';

/**
 * "What is this contract about?", «لخص هذا الملف», with a file chosen in the
 * file window and not open: nobody has read it. The model is told its name and
 * nothing else, and made the rest up: a contract that "ends on January 1,
 * 2027", an invoice of "$150 per month" (the break-test, 2027-01-01). ZOOD
 * says itself that the file was not read, and how to ask it.
 *
 * Only what needs the words of the file is taken. "How do I write a
 * contract?" is a question for the model, "compress this" is for a tool.
 */

const NOUN_EN =
  '(?:files?|pdfs?|documents?|docs?|contracts?|agreements?|leases?|invoices?|bills?|receipts?|reports?|letters?|polic(?:y|ies)|forms?|papers?|stud(?:y|ies)|articles?|manuals?|guides?|cvs?|resumes?|statements?|quotations?|quotes?|proposals?|presentations?|slides|spreadsheets?|sheets?|memos?|minutes|circulars?|certificates?|attachments?|scans?|tenders?|offers?)';
/** What may follow "the contract" when it is that one: "the contract law in Saudi" and "the policy of the bank" are others. */
const GOES_ON_EN =
  '(?= (?:say|says|said|about|is|are|was|were|ends?|expires?|starts?|begins?|runs?|has|have|does|do|need|needs|requires?|includes?|contains?|covers?|states?|mentions?|allows?|bans?|blocks?|forbids?|permits?|bills?|charges?|costs?|signed|dated|due|valid|and|or|to|into|in|for (?:me|my|us|our|him|her|them)|with|by|from|please|now|there|talks?|deals?|gives?|lists?|shows?|auto|automatically|renews?|really|actually|still|even|also|correct|right|wrong|ok|okay|paid|complete|finished|legal|binding)(?: |$)|$)';
const NEAR_EN = '(?:chosen|selected|attached|whole|entire|same|new|old|last|first|second|two|three|signed|scanned|rental|rent|lease|sales?|service|employment|work|annual|monthly|weekly|medical|insurance|bank|company|hr)';
const FILE_EN = `(?:(?:this|that|these|those)(?: ${NEAR_EN}){0,2} ${NOUN_EN}(?= |$)|(?:the|my|our|their|its)(?: ${NEAR_EN}){0,2} ${NOUN_EN}${GOES_ON_EN}|(?:both|all|each of) (?:of )?(?:the|these|those)? ?${NOUN_EN}(?= |$))`;
const IT_EN = '(?:this|it|these|them|that|those)';

const NOUN_AR =
  '(?:ملفات|ملف|مستندات|مستند|عقود|عقد|اتفاقيات|اتفاقيه|فواتير|فاتوره|تقارير|تقرير|خطابات|خطاب|سياسات|سياسه|لائحه|لوائح|نموذج|نماذج|استماره|كتاب|كتيب|دراسه|بحث|مقاله|مقال|وثائق|وثيقه|ايصال|كشف|مذكره|محضر|تعميم|شهاده|سيره|عرض|بوليصه|مناقصه|دليل|بي دي اف|pdf)';
/** «العقد», «بالعقد», «للفاتورة», «هالملف», «هذا العقد», «عقدي». Not «الفاتورة الإلكترونية»: a kind of them, not this one. */
const FILE_AR = `(?:(?:^| )(?:هذا|هذي|هذه|هاذا|هاذي|ذا|ذي|ذلك|هذاك) (?:ال)?${NOUN_AR}(?= |$)|(?:^| )(?:و|ف)?(?:(?:ب|ل|ك|ف)?ال|لل|(?:ب|ل|ع)?هال)${NOUN_AR}(?: (?:هذا|هذي|هذه|المرفق|المرفقه|المحدد|المحدده|المختار|المختاره|كامل|كامله|كله|كلها))?(?= (?!ال)|$| (?:الاجمالي|الكلي|النهائي)(?= |$))|(?:^| )(?:ب|ل|في )?${NOUN_AR}(?:ي|نا)(?= |$))`;

/** "Page 3", "clause 5", «المادة الخامسة»: nothing but the file has one. */
const PLACE_EN = '(?:(?:page|clause|article|section|paragraph|chapter|appendix|annex) (?:\\d+|one|two|three|four|five|ten)|the (?:first|second|third|last|next) (?:page|clause|article|section|paragraph|chapter))';
const PLACE_AR = '(?:ال)?(?:صفحه|ماده|بند|فقره|فصل|قسم|ملحق)(?: رقم)? (?:\\d+|ال(?:اول|اولي|ثاني|ثانيه|ثالث|ثالثه|رابع|رابعه|خامس|خامسه|سادس|سادسه|سابع|سابعه|ثامن|ثامنه|تاسع|تاسعه|عاشر|عاشره|اخير|اخيره))';

/** Parts of a paper: "what is the due date?", «كم المبلغ؟», with one chosen. */
const PART_EN =
  '(?:(?:contract|invoice|order|policy) (?:value|total|amount|price|date)|summary|value|total|total amount|amount|amount due|balance|rent|deposit|salary|due date|deadline|expiry date|end date|start date|notice period|duration|term|penalty|landlord|tenant|buyer|seller|supplier|customer|client|author|title|subject|parties|signatory|signatories|conclusion|conclusions|recommendations?|payment terms|main points|key points|invoice number|contract number|po number|iban|vat|vat amount|discount)';
const PART_AR =
  '(?:المبلغ|المجموع|الاجمالي|المبلغ الاجمالي|الايجار|الراتب|التامين|العربون|الضريبه|الخصم|المده|الموعد النهائي|تاريخ (?:الانتهاء|الاستحقاق|البدايه|البدء|النهايه|الاصدار)|المؤجر|الموجر|المستاجر|البائع|المشتري|المورد|العميل|المؤلف|العنوان|الموضوع|الاطراف|الطرف (?:الاول|الثاني)|الخلاصه|التوصيات|النقاط (?:المهمه|الرئيسيه)|رقم (?:الفاتوره|العقد))';

const POLITE_EN = '(?:(?:please|hey|hi|ok|okay|so|and|then|zood|can you|could you|would you|will you|kindly|just|quickly|i want to know|i need to know|let me know|tell me|do you know|check|find out|see) )*';
const ASKS_EN = new RegExp(
  `^${POLITE_EN}(?:what(?: s)?|whats|when|who|whom|whose|why|which|how (?:much|many|long|old|often|soon|does|do(?! (?:i|we|you) )|did|is|are|will)|is|are|isn t|was|were|does|doesn t|do(?! (?:i|we|you) (?:have to|need to|want)? ?(?:save|open|sign|print|send))|did|has|have|will|would|where (?:does|do|in)|if|whether|any|anything|by when|until when|under|according to)(?= )`,
);
/** "Can the tenant leave early under this contract?" */
const MAY_EN = new RegExp(`^${POLITE_EN}(?:can|may|must|should|shall|could|am i|are we|do (?:i|we)) .*(?:^| )(?:under|according to|as per|per|by) ${FILE_EN}`);
const WORK_EN = '(?:summari[sz]e|summary|sum(?:ming)? (?:up|this|it|these|the)|tl ?dr|outline|explain|translate|proofread|review|analy[sz]e|key points|main points|takeaways|gist|read|check|rewrite|rephrase|simplify|describe|compare|go (?:over|through)|overview|what(?: s| is) in)';
const PARTS_EN = '(?:dates?|names?|amounts?|numbers?|totals?|points|takeaways|ideas|summary|overview|outline|gist|list|clauses?|terms|conditions|obligations|deadlines?|figures|prices?|risks?|sections?|headings?|address(?:es)?|emails?|phones?|findings|action items|tasks|requirements|parties|details|information|info)';
const GETS_EN = new RegExp(`(?:^| )(?:extract|pull out|pull|list|find|get|give|show|tell|write|make|take out|pick out|highlight|bring|need|want)(?= ).*(?:^| )${PARTS_EN} (?:\\S+ ){0,3}?(?:in|from|of|inside|within|on) (?:${FILE_EN}|${IT_EN}$)`);
const WORKS_EN = new RegExp(`(?:^| )${WORK_EN}(?: (?:of|me|for me|up|out|between|aloud|to me|all|both|what|the (?:key|main) points (?:of|in|from)|quickly|briefly)){0,3} (?:${FILE_EN}|(?:${IT_EN})(?= (?:for me|to me|in (?:\\S+ )?(?:arabic|english|points|bullets|short|brief|detail|simple words|plain words|one|two|three|\\d+)|to (?:arabic|english)|into (?:arabic|english)|please|briefly|quickly|aloud|out loud|out)(?: |$)|$))`);
const REPLIES_EN = new RegExp(`(?:^| )(?:reply|respond|response|answer|comment) (?:(?:to|on) )?${FILE_EN}|(?:^| )(?:tell|teach) (?:me|us) (?:more |everything |something )?about ${FILE_EN}|(?:^| )(?:turn|put|make|rewrite) ${FILE_EN} (?:in|into) (?:\\S+ ){0,2}(?:points|bullets|summary|table of contents|words)(?= |$)`);
const AT_A_PLACE = new RegExp(`^${POLITE_EN}(?:what|whats|who|when|does|is|read|summari[sz]e|explain|translate)(?= ).*(?:^| )${PLACE_EN}(?= |$)(?! (?:of|in) (?!this|the|it))|(?:^| )و?(?:وش|ايش|شو|ماذا|ما|هل|لخص|تلخص|اشرح|تشرح|ترجم|تترجم|اقرا|تقرا|كم|مين|متي)(?= ).*(?:^| )(?:في |ب|من )?${PLACE_AR}(?= |$)`);
/** What is asked of a file that is only "it": what it says. */
const SAYS_EN =
  `(?:(?:does|did|do|doesn t) ${IT_EN} (?:\\S+ )?(?:say|mention|include|contain|cover|state|require|allow|forbid|ban|expire|end|start|begin|cost|charge|bill|talk|discuss|need|explain|mean|ask|give|list|show)|(?:what|whats|what s)(?: is| s| are)? ${IT_EN} (?:all )?about|(?:what(?: s| is)|anything|everything|something) (?:written )?(?:in|inside) ${IT_EN}|(?:is|are|was|were) ${IT_EN} (?:signed|valid|expired|dated|confidential|legal|binding|addressed|written|about|correct)|when (?:do|should|must) (?:i|we) (?:have to |need to )?(?:pay|sign) ${IT_EN}|who (?:signed|wrote|issued|sent|made) ${IT_EN}|${IT_EN} (?:says?|is about|ends?|expires?))`;

// What can be said of a file that nobody has read: where it is, its kind, what to do with it, how ZOOD does it.
const NOT_EN = new RegExp(
  [
    `^${POLITE_EN}how (?:to|(?:do|can|could|should|would) (?:i|we|you))(?= |$)`,
    `(?:^| )(?:what|which) (?:type|kind|format|app|program|software|tool|extension)(?= |$)`,
    `(?:^| )what (?:can|could|should|do|would|will) (?:i|we|you) (?:\\S+ )?(?:do|use|call|name)(?= |$)`,
    `(?:^| )(?:name|extension|format|type|location|path) of (?:${FILE_EN}|${IT_EN})`,
    `(?:^| )where (?:is|are|s|did|can|should)(?= |$)`,
    `(?:^| )(?:is|are|was|were|isn t) (?:${FILE_EN}|${IT_EN}) (?:\\S+ )?(?:open|opened|selected|chosen|saved|safe|locked|encrypted|protected|password|ready|damaged|corrupt(?:ed)?|broken|scanned|searchable|editable|a (?:pdf|word|scan|picture|virus)|on (?:my|the)|in (?:my|the) (?:folder|desktop|library|downloads))(?= |$)`,
    `(?:^| )(?:did|have|has) (?:i|we|you|anyone|someone) (?:\\S+ )?(?:open|opened|save|saved|download|downloaded|delete|deleted|rename|renamed|move|moved|edit|edited|send|sent|select|selected)(?= |$)`,
    String.raw`(?:^| )(?:can|could|won|does|doesn|did|didn|cannot|do|don)(?: t)? (?:i |we |it |zood )?(?:edit|open|print|save|copy|convert|compress|send|share|delete|move|rename|search|select|scroll|load)(?= |$)`,
    `(?:^| )(?:created|modified|downloaded|last (?:opened|changed|saved|edited))(?= |$)`,
  ].join('|'),
);

const POLITE_AR = '(?:(?:لو سمحت|من فضلك|ممكن|طيب|زود|يا زود|هل|و|ابي|ابغي|ابغا|اريد|ودي|اعرف|تقدر|تقدرين|قل لي|قول لي|قولي لي|قلي|تقول لي|علمني(?! عن)|خبرني(?! عن)|اخبرني(?! عن)|تعلمني|شوف|شيك|تاكد|اذا|ان) )*';
const ASKS_AR = new RegExp(`^${POLITE_AR}و?(?:متي|كم|وش|ايش|شو|ما|ماهو|ماهي|ماذا|مين|من|هل|ليش|لماذا|لمن|وين|اين|في اي|فيه|في|كيف|اي|اذا|ايه|بكم|الي متي|حتي متي|موضوع|محتوي|ملخص|عن ماذا|عن ايش|عن وش|عن شو|(?:كلم|حدث|علم|خبر|اخبر)ني عن)(?= )`);
const WORK_AR = '(?:^| )و?(?:[تاني]?لخص|تلخيص|ملخص|اختصر|تختصر|اختصار|[تاني]?شرح|اشرح|[تاني]?ترجم|ترجمه|اقرا|تقرا|قراءه|[تاني]?راجع|مراجعه|[تاني]?دقق|تدقيق|[تاني]?حلل|تحليل|[تاني]?قارن|مقارنه|اهم (?:ال)?(?:نقاط|ما)|(?:ال)?نقاط|ابرز|زبده|خلاصه|محتوي|محتويات|مضمون|نبذه|[تاني]?وضح|فسر|تفسر)';
const WORKS_AR = new RegExp(`${WORK_AR}(?: لي| لنا)?(?: (?:ما في|ما جاء في|اللي في|عن|من|في|بين|كل|محتوي|محتويات|مضمون|اهم|الرئيسيه|المهمه|النقاط|نقاط)){0,3}(?=(?:${FILE_AR}))|(?:^| )و?(?:[تاني]?لخص|اختصر|اشرح|تشرح|[تاني]?ترجم|راجع|دقق|حلل|اقرا|تقرا)(?:ه|ها|هم)(?= |$)|(?:^| )و?(?:[تاني]?لخص|اختصر|اشرح|[تاني]?ترجم|اقرا|راجع|دقق|حلل)(?: لي| لنا)? (?:هذا|هذي|هذه)(?= (?:لي|بالعربي|بالانجليزي|للعربي|للانجليزي|للعربيه|للانجليزيه|باختصار|في)|$)`);
const GETS_AR = new RegExp(`(?:^| )و?(?:استخرج|تستخرج|طلع|تطلع|هات|عطني|اعطني|تعطيني|ابي|ابغي|ابغا|اريد|اكتب|دور|ابحث|اذكر|عدد|جيب)(?: لي| لنا)? (?:\\S+ ){0,2}?(?:ال)?(?:تواريخ|تاريخ|اسماء|اسم|مبالغ|مبلغ|ارقام|رقم|مجموع|ملخص|نقاط|بنود|بند|شروط|التزامات|مواعيد|موعد|معلومات|تفاصيل|عناوين|اطراف|مخاطر|اسعار|سعر|خلاصه|محتوي)(?= ).*(?:${FILE_AR}|(?:منه|منها|فيه|فيها)$)`);
const REPLIES_AR = new RegExp(`(?:^| )و?(?:رد|ارد|ترد|جاوب|اكتب رد|اكتب لي رد|سوي رد|جهز رد) (?:علي|عن) ?(?=.*(?:${FILE_AR}))`);
const SAYS_AR =
  /^(?:.* )?(?:(?:وش|ايش|شو|ماذا|ما) (?:يقول|تقول|فيه|فيها|محتواه|محتواها|موضوعه|موضوعها|مضمونه)|(?:وش|ايش|شو|ما|ماذا)(?: (?:هو|هي))? (?:المكتوب|مكتوب|الموجود)(?: (?:فيه|فيها|هنا))?|عن (?:ايش|وش|ماذا|شو) (?:يتكلم|يتحدث|تتكلم|تتحدث|هذا|هذي)|(?:متي|هل|كم|وش|ايش) .*(?:فيه|فيها|ينتهي|تنتهي|يبدا|تبدا|ينص|تنص|يذكر|تذكر)|(?:مين|من) (?:وقعه|وقعها|كتبه|كتبها|اصدره|اصدرها)|موضوعه|محتواه)$/;

const NOT_AR = new RegExp(
  [
    // «كيف أكتب العقد؟», «كيف نوقع الملف؟»: how it is done. «كيف ينتهي العقد؟» is in it.
    String.raw`(?:^| )(?:كيف|شلون|طريقه) (?!ي|هو|هي)\S+`,
    // «ما هو العقد؟», «وش معنى العقد؟», «الفرق بين العقد والاتفاقية»: contracts as such.
    `^${POLITE_AR}(?:ما هو|ما هي|ماهو|ماهي|وش هو|وش هي|ايش هو|ايش هي|وش يعني|ايش يعني|ما معني|وش معني|ايش معني|معني|تعريف) (?:ال)?${NOUN_AR}$`,
    `(?:^| )(?:الفرق|فرق) بين `,
    String.raw`(?:^| )(?:وش|ايش|شو|ماذا) (?:اسوي|اسويه|نسوي|تسوي|افعل|تقدر|اقدر|اكتب|اسمي|اسميه|يمديك)(?= |$)`,
    `(?:^| )(?:وين|اين|فين) (?:${FILE_AR.replaceAll('(?:^| )', '')}|هو|هي|حفظت|راح|القي|احفظ)`,
    String.raw`(?:^| )(?:نوع|صيغه|امتداد|اسم) (?:هذا |هذي |هذه )?(?:ال)?(?:ملف|مستند)(?= |$)`,
    String.raw`(?:^| )(?:مفتوح|محفوظ|محدد|محمي|مقفل|جاهز|امن|سليم|خربان|تالف|عدلته|فتحته|حذفته|ارسلته|حفظته|حملته)(?= |$)`,
    String.raw`(?:^| )هل (?:تقدر|تقدرين|تستطيع|يمديك|اقدر|نقدر|يمكن|ممكن|بامكانك)(?= |$)(?!.*(?:حسب|وفق|بموجب))`,
  ].join('|'),
);

const CAN_IT = new RegExp(`^${POLITE_EN}(?:(?:can|could|may|should|shall|must) (?:i|we|you(?! (?:please |kindly )?(?:tell|let|say|check|find out|see|look))|zood|this|it|these)|(?:is|would) it (?:be )?possible|is there a way)(?= |$)`);
const WH_EN = new RegExp(`^${POLITE_EN}(?:what|when|who|which|why|how (?:much|many|long))(?= )`);

/** A file named after what it is. */
const A_KIND = new RegExp(`^(?:${NOUN_EN}|(?:ال)?${NOUN_AR})$`);

// What papers have in them, asked with no paper named: "is there a termination clause?", «متى موعد الدفع؟». Left to the
// model, 23 of 82 such questions were, and it said "12 months" of a warranty nobody had read (the judge, 2027-01-01).
const IN_PAPERS_EN =
  '(?:rent|payments?|installments?|instalments?|invoice|penalt(?:y|ies)|late fees?|fees?|fine|deposit|down payment|warranty|guarantee|notice|notice period|termination|terms?|clauses?|landlord|tenant|lessor|lessee|supplier|vendor|contractor|buyer|seller|client|customer|employer|employee|part(?:y|ies)|first party|second party|salary|allowances?|bonus|probation(?: period)?|working hours|overtime|vat|tax|total|subtotal|amount|balance|discount|price|cost|delivery|delivery date|due date|duration|annual leave|sick leave|vacation|obligations?|responsibilit(?:y|ies)|liability|insurance|coverage|deductible|jurisdiction|governing law|signatures?|signatory|expiry|expiration|renewal|auto renewal|effective date|start date|end date|scope(?: of work)?|deliverables|milestones|arbitration|non compete|confidentiality|exclusivity|contract|agreement|lease|policy|invoice number|reference number|account number|iban|currency|bank account|address|phone number|recommendations?|conclusions?|findings|results|results section)';
/** Asked of the world and not of a paper: "what is the average salary", "the laws in Saudi". */
const OF_THE_WORLD = /(?:^| )(?:average|typical|typically|usual|usually|normal|normally|generally|in general|best|minimum wage|laws?|legal|market|gold|oil|dollars?|euros?|riyals?|zakat|ramadan|eid|hajj|visa|iqama|saudi|toyota|iphone|ipad|laptop|country|world|mean|means|meaning|stand for|definition|example|examples|difference)(?= |$)|(?:^| )in (?!this|that|the (?:contract|agreement|lease|invoice|policy|file|document|report|letter)|it|my|our|total|advance|full|cash|case|writing|words|arabic|english)\S+(?: \S+)?$|(?:^| )(?:متوسط|عاده|غالبا|افضل|قانون|قوانين|الالكترونيه|القيمه المضافه|نظام العمل|يعني|معني|تعريف|الفرق|الذهب|الدولار|الزكاه|رمضان|العيد|الحج|الدراس[هة]|ايفون|ايباد|تويوتا)(?= |$)|(?:^| )(?:في |ب)(?:ال)?(?:سعوديه|رياض|جده|عالم|امارات|مملكه)(?= |$)/;
const PART_OF_ONE_EN = new RegExp(
  `^${POLITE_EN}(?!.*(?:^| )my (?:phone|mobile|address|email|bank|name|id)(?= |$))(?:${[
    `(?:is|are|was|were) there (?:an?|any|some) (?:\\S+ ){0,2}${IN_PAPERS_EN}(?: .*)?`,
    `any (?:\\S+ ){0,2}${IN_PAPERS_EN}(?: clauses?| fees?| terms?)?`,
    `(?:is|are|was|were) (?:the |our |my )?${IN_PAPERS_EN} (?:included|paid|due|refundable|covered|payable|extra|fixed|monthly|yearly|annual|inclusive|exclusive|separate|correct|right|signed|mentioned|stated|valid|renewable|transferable|free)(?: .*)?`,
    `(?:do|does|did) (?:the |our |my )(?:\\S+ )?${IN_PAPERS_EN}(?: .*)?`,
    `(?:what|whats|who|when|how much|how long|how often|which|where)(?: (?:is|are|s|was|were|re|will|does|do))? (?:the|our|my) (?:\\S+ ){0,2}${IN_PAPERS_EN}(?: s)?(?: (?!of )\\S+){0,3}`,
    `what(?: is| s| are)? the (?:penalty|fine|fee|charge|process|terms|conditions|deadline|limit|cost) for (?:late|early|delayed|missed|cancell?ing|cancell?ation|termination|breaking|leaving|not) ?.*`,
    `what happens (?:if|when) (?:we|i|they|he|she|someone|the \\S+|either party) (?:\\S+ )?(?:pays?|cancels?|terminates?|leaves?|breach(?:es)?|break|miss(?:es)?|delays?|quits?|defaults?|signs?|return|renew|stop|late|am late|are late)(?: .*)?`,
    `how much (?:do|did|must|should|will) (?:we|i|they) (?:owe|pay|have to pay|need to pay|get|receive)(?: .*)?`,
    `how many (?:\\S+ )?(?:days? off|(?:vacation|leave|holiday|sick|annual leave|working|notice|probation) (?:days?|hours?|months?)|days? of (?:leave|notice|vacation)|installments?|payments?|copies|signatures|parties|clauses|pages|rooms)(?: .*)?`,
    `(?:can|could|may|must|should|do|am) (?:we|i|they|he|she|the \\S+|either party) (?:\\S+ )?(?:\\S+ )?(?:cancel|terminate|end|break|renew|extend|sublet|withdraw|get out of|opt out|allowed|entitled|obliged|required|responsible|liable|owe)(?: (?:the|this|my|our|it|a) ?)?(?:contract|agreement|lease|order|policy|early|to .*|for .*|notice|refund)?(?: early| before .*| at any time| anytime| without .*)?`,
    `(?:what|anything) (?:do|should|must) (?:i|we) (?:need to |have to |should )?(?:know|check|look at|watch|look out for|worry about)(?: \\S+)? ?before (?:i |we )?sign(?:ing)?(?: .*)?`,
    `(?:does|will|is) it (?:auto|automatically|renew|really|still|ever|include|have).*`,
    `who (?:(?:has to |must |should |will )?pays?|(?:is|are) (?:responsible|liable)) for .*`,
    `(?:is|are) (?:the )?\\S+ (?:included|refundable|covered)(?: .*)?`,
    `(?:do|did|will|when do|when will) (?:we|i) (?:get|have|receive) (?:an?|any|the|paid)(?: (?:\\S+ )?${IN_PAPERS_EN})?(?: .*)?`,
    `who (?:is|are) (?:it|they|we) (?:with|for|from|addressed to|between)`,
    // Read by the model as the world's, each with the paper saying otherwise in front (the judge's second list, 2027-01-01).
    `(?:is|are) (?:an? |the )?(?:${IN_PAPERS_EN} (?:required|needed)|(?:pets|guests|smoking|subletting|refunds|returns|extensions) (?:allowed|permitted))`,
    `(?:do|must|should|how much|how many \\S+) (?:.*)?(?:^| )notice(?: .*)?`,
    `(?:can|could|may|will|did|do) (?:they|the (?:landlord|tenant|owner|employer|supplier|company|client|buyer|seller)) (?:raise|increase|change|cancel|end|terminate|give|charge|add|include|agree to|keep|owe|promise|offer|refund)(?: \\S+){0,2} ${IN_PAPERS_EN}(?: early| us| me| first)?`,
    `how much (?:tax|vat|discount|interest|deposit|rent|notice) (?:did|do|does|will|must|should) (?:they|we|i)(?: .*)?`,
    `which (?:court|law|bank|currency|party) (?:applies|handles|governs|pays|signs|signed|is responsible|must|has to|can)(?: .*)?|what law (?:applies|governs)(?: .*)?`,
    `is there anything about (?:the |our |my )?${IN_PAPERS_EN}`,
    `(?:what|which|is|are|how) .* (?:in|on) it|what .* is it in`,
    `(?:give|show|tell|write)(?: me| us)? (?:an? |the )?(?:one|two|three|\\d)[ -](?:line|sentence|point) summary`,
  ].join('|')})$`,
);
const IN_PAPERS_AR =
  '(?:(?:ال|لل|بال|ل|ب)?(?:ايجار|دفع|دفعات|دفعه|سداد|قسط|اقساط|غرامه|غرامات|شرط|شروط|شرط جزائي|شرط الجزائي|عربون|ضمان|كفاله|اشعار|الغاء|فسخ|انهاء|تجديد|مورد|موجر|مستاجر|بائع|مشتري|عميل|مقاول|موظف|طرف|اطراف|طرفين|راتب|بدل|بدلات|اجازه|اجازات|ضريبه|مجموع|اجمالي|مبلغ|خصم|تسليم|توصيل|تامين|تغطيه|مسووليه|التزامات|بند|بنود|سريه|تحكيم|توقيع|تواقيع|استحقاق|انتهاء|بدايه|نهايه|نطاق العمل|فتره التجربه|ساعات العمل|نتائج|توصيات|خلاصه|قيمه|تكلفه|رسوم|عقد|فاتوره|اتفاقيه|خطاب|تقرير|سياسه|لائحه|وثيقه|بوليصه))';
const PART_OF_ONE_AR = new RegExp(
  `^${POLITE_AR}و?(?:${[
    `(?:فيه|في|فيها|يوجد|توجد|هناك|هنالك|عليه|عليها|علينا|يتضمن|يشمل|تشمل) (?:\\S+ ){0,2}?${IN_PAPERS_AR}(?: .*)?`,
    `(?:متي|كم|مين|من|لمن) (?:هو |هي |هم )?(?:\\S+ ){0,2}?${IN_PAPERS_AR}(?: .*)?`,
    `(?:وش|ايش|شو|ما|ماهو|ماهي|ماذا) (?:هو |هي |هم )?(?:اسم|رقم|شروط|شرط|قيمه|مبلغ|مده|فتره|تاريخ|موعد|نسبه|عنوان|عقوبه|غرامه|التزامات|حقوق|بنود|تفاصيل|طريقه|اليه|مسووليات|اسماء) ${IN_PAPERS_AR}(?: .*)?`,
    `(?:وش|ايش|شو|ما|ماهو|ماهي) (?:هو |هي |هم )?(?!(?:ال)?(?:ضريبه|ضمان|كفاله|تامين|عقد|فاتوره|اتفاقيه|سياسه)$)(?=ال)${IN_PAPERS_AR}(?: (?!ال(?!مطلوب|مستحق|جزائي|كلي|اجمالي|نهائي)).*)?`,
    `(?:وش|ايش|شو|ماذا) (?:يصير|يحصل|يحدث|بيصير|صار) (?:اذا|لو|ان) .*(?:تاخر|الغ|لغ|فسخ|دفع|ندفع|ادفع|سدد|انسحب|جدد|خالف|وقع).*`,
    `(?:كم|وش|ايش) (?:يوم|شهر|ساعه|دفعه|قسط) .*(?:اجاز|اشعار|انذار|مهله|لي|لنا|علينا|عمل|دوام|تجرب).*`,
    `(?:ا|ن)?(?:قدر|يحق لي|يحق لنا|يحق|لازم|يلزمني|يلزمنا) (?:ان )?(?:\\S+ )?(?:\\S*(?:لغي|فسخ|نهي|جدد|مدد|نسحب|طلع|دفع)\\S*)(?: .*)?`,
    `(?:مين|من) (?:هو )?(?:المسوول|مسوول|يدفع|يتحمل|الملزم)(?: .*)?`,
    `(?:كم|وش) (?:باقي|بقي|المتبقي|المطلوب) (?:علي|علينا|مني|منا|لنا|لي)(?: .*)?`,
    `ال\\S+ (?:مشمول|مشموله|يشمل|تشمل|مدفوع|مدفوعه|مسترد|مسترده|ضمن)(?: .*)?`,
    `(?:كم|وش|ماهي|ما هي) (?:راتبي|اجازتي|اجازاتي|التزاماتي|التزاماتنا|حقوقي|حقوقنا|مسوولياتي|مسوولياتنا|مستحقاتي|مستحقاتنا)(?: .*)?`,
    `(?:لازم|يلزم|يلزمني) .*(?:اشعار|كفيل|ضامن|عربون|تامين)(?: .*)?`,
    `(?:يحق لهم|يقدرون) (?:ان )?\\S+ ${IN_PAPERS_AR}`,
    `(?:وش|ايش|كم|ما|ماهو) (?:هو )?(?:رقم (?:ال)?(?:حساب|ايبان|فاتوره|عقد|مرجع)|نطاق العمل|ال(?:بنود|شروط|نقاط) (?:المهمه|الاساسيه|الرئيسيه))(?: .*)?`,
    `(?:فيه|فيها|يوجد|هناك) (?:فتره|مهله|مده) \\S+`,
    `(?:ال)?(?:اسعار|مبالغ|رسوم|ايجار|سعر|مبلغ) (?:شامله?|تشمل|يشمل)(?: .*)?`,
    `(?:يغطي|تغطي) .*`,
    `(?:يتجدد|تتجدد|ينتهي|تنتهي|يشمل|تشمل|يتضمن|ساري|موقع|مدفوع|مدفوعه) ?.*`,
  ].join('|')})$`,
);
/** What is made of the whole of it, with no file named: "give me the key points", «ابي ملخص», «قارن بين العقدين». */
const OF_ALL_OF_IT =
  /^(?:(?:please|can you|could you|just|zood) )*(?:(?:give|show|tell|send|write)(?: me| us)? |i (?:want|need) |make |do )?(?:the |an? |some |its )?(?:quick |short |brief |full |main |key |important |most important )*(?:summary|overview|key points|main points|points|highlights|takeaways|bullet points|tl ?dr|gist)(?: please| of it| in (?:arabic|english)| in \S+ (?:points|lines|words))?$|(?:^| )(?:turn|put|make) (?:this|it|these|them) (?:in|into) (?:\S+ ){0,2}(?:points|bullets|summary|table)(?= |$)|(?:^| )(?:summari[sz]ing|summary of|key points (?:of|in|from)|main points (?:of|in|from)) (?:it|this|(?:the|this|that|my|our) (?:\S+ )?(?:contract|agreement|lease|invoice|report|letter|file|document|pdf|policy|attachment))(?= |$)|(?:^| )و?(?:عطني|اعطني|ابي|ابغي|ابغا|اريد|هات|جهز لي|سو لي|سوي لي|اكتب لي|حط لي|طلع لي|ممكن)(?: لي)? (?:ال|اهم ال|اهم |ابرز ال|ابرز )?(?:ملخص|نقاط|نقاط (?:ال)?(?:مهمه|رئيسيه)|خلاصه|زبده|نبذه)(?: (?:سريع|سريعه|قصير|مختصر|عنه|عنها|له|لها|منه|منها|بالعربي|بالانجليزي))*$|(?:^| )(?:قارن|الفرق|فرق)(?: لي)? (?:بين )?(?:ال)?(?:عقدين|ملفين|فاتورتين|تقريرين|عرضين|نسختين|مستندين|اتفاقيتين)(?= |$)|(?:^| )(?:وش|ايش|شو|ماذا|عن ايش|عن وش) (?:يتكلم|يتحدث|تتكلم|تتحدث|يقول|تقول)(?: (?:عنه|عنها|فيه|فيها))?$/;

/** The words given with the request: "translate this: …", "explain: «…»". Nothing of the file is wanted. */
const GIVEN = /[:：\n]\s*\S[\s\S]{14,}|["«“][^"»”]{15,}["»”]/;

/**
 * Whether answering needs the words of a chosen file. `names`: the files
 * chosen. `alone`: nothing was said before that "it" or "the total" could be
 * of (an answer still on the island's card).
 */
export function asksWhatItSays(words: string, names: readonly string[], alone = true): boolean {
  if (names.length === 0) return false;
  let said = flat(words);
  // A file said by its name is "this file".
  const arabic = /[\u0600-\u06FF]/.test(words.replace(/\S+\.\w{2,4}(?=\s|$)/g, ''));
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const stem = flat(name.replace(/\.\w{1,5}$/, ''));
    // "Contract.pdf" makes no "what is a contract?" a question about it.
    const called = A_KIND.test(stem) ? [flat(name)] : [flat(name), stem];
    if (called.length === 1) said = said.replace(new RegExp(`((?:^| )(?:summari[sz]e|explain|translate|review|read|does|did|in|of)) ${stem}(?= |$)`), '$1 this file');
    for (const one of called) {
      const at = ` ${said} `.indexOf(` ${one} `);
      if (one.length < 3 || at < 0) continue;
      const before = ` ${said} `.slice(0, at).replace(/(?: (?:the|this|my|هذا|هذي|هذه|ملف|الملف))+$/, '');
      const after = ` ${said} `.slice(at + one.length + 2).replace(/^(?:file|pdf|document)(?= |$)/, '');
      said = `${before} ${arabic ? 'هذا الملف' : 'this file'} ${after}`.replace(/\s+/g, ' ').trim();
    }
  }
  return ofAPaper(said, words, alone);
}

/**
 * Whether the words ask what a paper says, one chosen, open in front or only
 * spoken of: "how much is the rent?", «هل فيه شرط جزائي؟». "What is a contract?"
 * does not.
 */
export function asksOfAPaper(words: string): boolean {
  return ofAPaper(flat(words), words, true);
}

const HOW_TO = /^(?:how (?:do|can|should) (?:i|we|you)|كيف) /;
/** What papers say how to do: "how do I cancel?", «كيف أجدد العقد؟» (the judge's third list, 2027-01-02). */
const SAID_IN_PAPERS =
  /(?:^| )(?:cancel|terminate|renew|extend|withdraw|opt out|get out|leave|quit|resign|end|pay|claim|return|refund|get a refund|get my money back|complain|appeal|object|dispute|apply|sublet|contact|reach)(?= (?:it|this|early|them|the|my|our|for|from|against|a (?:claim|refund|complaint))(?= |$)|$)|(?:^| )(?:ا|ن|ي)?(?:جدد|الغي|لغي|فسخ|نهي|مدد|نسحب|دفع|سدد|عترض|شتكي|طالب|سترد|سترجع|رجع|ستلم|قدم|تواصل)(?= |$)/;

/**
 * Plainly of the world, whatever is open in front: "what is a contract?",
 * "who wrote Hamlet?", "the average rent in Riyadh". A paper in front cannot
 * say otherwise of these.
 */
export function asksOfTheWorld(words: string): boolean {
  const said = flat(words);
  return (
    OF_THE_WORLD.test(said) ||
    /^(?:what|who) (?:is|are|was|were) (?:an? |(?:the )?(?:capital|population|president|king|ceo|currency|largest|biggest|tallest|smallest|fastest|time|weather)(?= ))|^who (?:wrote|invented|discovered|painted|founded|won)(?= )/.test(said) ||
    /^(?:وش|ايش|شو|ما|كم) (?:هي |هو )?(?:عاصمه|سكان|عدد سكان|الطقس|الساعه)(?= |$)|^(?:مين|من) (?:هو )?(?:كتب|كاتب|اخترع|مخترع|ملك|رييس|رئيس|فاز)(?= )/.test(said) ||
    (HOW_TO.test(said) && !SAID_IN_PAPERS.test(said))
  );
}

/** `said`: the words as they are compared. */
function ofAPaper(said: string, words: string, alone: boolean): boolean {
  if (words.length > 300 || GIVEN.test(words)) return false;
  if (toolCommand(words) !== null || (aboutSize(words) && !writtenInIt(words))) return false;
  const works = WORKS_EN.test(said) || GETS_EN.test(said) || REPLIES_EN.test(said) || WORKS_AR.test(said) || GETS_AR.test(said) || REPLIES_AR.test(said);
  if (NOT_EN.test(said) || NOT_AR.test(said)) return false;
  // «متى تبدأ الدراسة؟»: school, not a study in a file.
  if (/^متي \S+ (?:الدراسه|المدارس|الجامعه|المدرسه)$/.test(said)) return false;
  if (alone && (OF_ALL_OF_IT.test(said) || ((PART_OF_ONE_EN.test(said) || PART_OF_ONE_AR.test(said)) && !OF_THE_WORLD.test(said)))) return true;
  if (works || MAY_EN.test(said) || AT_A_PLACE.test(said)) return true;
  // "Can I add a password to this file?" is of what ZOOD does.
  if (CAN_IT.test(said) || (ordersIt(words) && !WH_EN.test(said))) return false;
  const asked = ASKS_EN.test(said) || ASKS_AR.test(said) || /[?؟]\s*$/.test(words);
  if (!asked && !/^(?:give|show|tell) me the (?:\S+ )?\S+$/.test(said)) return false;
  if (new RegExp(FILE_EN).test(said) || new RegExp(FILE_AR).test(said)) return true;
  if (!alone || OF_THE_WORLD.test(said)) return false;
  return (
    new RegExp(`(?:^| )${SAYS_EN}(?= |$)`).test(said) ||
    new RegExp(`^${POLITE_EN}(?:what|whats|who|when|how much|how long|which|give me|show me|tell me)?(?: ?(?:is|are|s|was|were))? ?(?:the )${PART_EN}$`).test(said) ||
    SAYS_AR.test(said) ||
    new RegExp(`^${POLITE_AR}و?(?:كم|وش|ايش|شو|ما|ماهو|ماهي|مين|من|متي)(?: (?:هو|هي|هم|يكون))? ${PART_AR}$`).test(said)
  );
}
