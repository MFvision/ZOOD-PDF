/**
 * Requests people make of Ask ZOOD, in English and Saudi Arabic, with what
 * each must reach (`coverage.test.ts`): `book:<command>`, `setting:<id>=<choice>`,
 * `page:<section>`, or `MODEL` (left to the models). `|` separates answers
 * that are all right. PHRASES were written with the matcher; FRESH were
 * written afterwards and not tuned on, to keep the measure honest.
 */
export const PHRASES: Array<[string, string]> = [
  // The trigger
  ['change the menu', 'setting:menuBar|page:appearance'],
  ['change the menu style', 'setting:menuBar'],
  ['show all commands in the menu bar', 'setting:menuBar=all'],
  ['make the menu custom', 'setting:menuBar=custom'],
  ['use sub-menus', 'setting:menuBar=menus'],
  ['غير القائمة', 'setting:menuBar|page:appearance'],
  ['غير شكل القائمة', 'setting:menuBar'],
  ['خل القائمة مخصصة', 'setting:menuBar=custom'],
  ['ابي القوائم المنسدلة', 'setting:menuBar=menus'],
  ['change the tools in the menu', 'setting:menuBarItems|setting:menuBar|setting:shellMenuTools'],
  ['which commands show as buttons', 'MODEL|setting:menuBarItems'],
  ['change the sidebar tools', 'setting:sidebarTools|page:home'],
  // Menu commands EN
  ['open a file', 'book:open'], ['save', 'book:save'], ['save the file', 'book:save'], ['print this', 'book:print'],
  ['print', 'book:print'], ['close the document', 'book:close'], ['undo', 'book:undo'], ['undo that', 'book:undo'],
  ['redo', 'book:redo'], ['edit the text', 'book:edit-mode|book:tool-edit'], ['find invoice', 'book:find?invoice'],
  ['search for total amount', 'book:find'], ['go to page 5', 'book:goto#5'], ['page 12', 'book:goto#12'],
  ['zoom in', 'book:zoom-in'], ['make it bigger', 'book:zoom-in'], ['zoom out', 'book:zoom-out'], ['fit to width', 'book:fit-width'],
  ['fit the whole page', 'book:fit-page'], ['actual size', 'book:actual'], ['show thumbnails', 'book:left-pane'],
  ['show bookmarks', 'book:pane-bookmarks'], ['show attachments', 'book:pane-attachments'], ['hide the side panel', 'book:left-pane'],
  ['open the tools panel', 'book:right-pane'], ['highlight text', 'book:markup|book:tool-comment'], ['read it to me', 'book:read-aloud'],
  ['read aloud', 'book:read-aloud'], ['stop reading', 'book:read-aloud'], ['start presenting', 'book:present'], ['present', 'book:present'],
  ['connect my phone', 'book:phone-remote'], ['phone remote', 'book:phone-remote'], ['open settings', 'book:settings|page:'],
  ['about zood', 'book:about'], ['what version is this', 'book:about|setting|page:about'], ['help', 'book:support|book:tour'], ['report a problem', 'book:report'],
  ['suggest an idea', 'book:ideas'], ['start the tour', 'book:tour'], ['keyboard shortcuts', 'book:shortcuts|setting:shortcuts'], ['go home', 'book:home'],
  ['earlier versions of this file', 'book:versions'], ['save a copy', 'book:save-device'], ['two pages side by side', 'book:layout-two|setting:pageLayout=two'],
  ['rotate the pages then compress it', 'book:tool-organize+tool-compress'], ['save and print', 'book:save+print'],
  ['flatten the form', 'book:flatten'], ['flatten this pdf', 'book:flatten'], ['flatten it', 'book:flatten'], ['make the form final', 'book:flatten'],
  ['ثبت النموذج', 'book:flatten'], ['ثبت الفورم', 'book:flatten'], ['تثبيت النموذج', 'book:flatten'], ['سطح النموذج', 'book:flatten'],
  // Tools EN
  ['compress', 'book:tool-compress'], ['compress this file', 'book:tool-compress'], ['make the file smaller', 'book:tool-compress'],
  ['merge files', 'book:tool-combine'], ['combine pdfs', 'book:tool-combine'], ['convert to word', 'book:tool-export'], ['export to excel', 'book:tool-export'],
  ['convert it to powerpoint', 'book:tool-export'], ['sign it', 'book:tool-fillSign'], ['add my signature', 'book:tool-fillSign'], ['fill the form', 'book:tool-fillSign'],
  ['add a password', 'book:tool-protect'], ['protect the file', 'book:tool-protect'], ['remove the password', 'book:tool-protect'], ['redact', 'book:tool-redact'],
  ['black out names', 'book:tool-redact'], ['compare two files', 'book:tool-compare'], ['ocr', 'book:tool-ocr'], ['make the scan searchable', 'book:tool-ocr'],
  ['rotate pages', 'book:tool-organize'], ['delete page 3', 'book:tool-organize'], ['split the pdf', 'book:tool-organize'], ['extract pages', 'book:tool-organize'],
  ['add page numbers', 'book:tool-pageMarks'], ['add a watermark', 'book:tool-pageMarks'], ['create a new pdf', 'book:tool-create'], ['make a form', 'book:tool-prepareForm'],
  ['add comments', 'book:tool-comment'], ['open the library', 'book:tool-library'], ['batch processing', 'book:tool-batch'], ['check accessibility', 'book:tool-accessibility'],
  ['digital signature', 'book:tool-certificates'], ['pdf/a', 'book:tool-standards'], ['ask the ai', 'book:tool-ai'], ['summarize this document', 'MODEL'],
  // Menu commands AR
  ['افتح ملف', 'book:open'], ['احفظ', 'book:save'], ['احفظ الملف', 'book:save'], ['اطبع', 'book:print'], ['اطبع الملف', 'book:print'],
  ['سكر الملف', 'book:close'], ['تراجع', 'book:undo'], ['رجع اللي سويته', 'book:undo'], ['اعادة', 'book:redo'], ['عدل النص', 'book:edit-mode|book:tool-edit'],
  ['ابحث عن الفاتورة', 'book:find'], ['روح للصفحة ٥', 'book:goto#5'], ['الصفحة 3', 'book:goto#3'], ['كبر', 'book:zoom-in'], ['صغر', 'book:zoom-out'],
  ['ملاءمة العرض', 'book:fit-width'], ['الحجم الفعلي', 'book:actual'], ['اعرض الصور المصغرة', 'book:left-pane'], ['اظهر الاشارات المرجعية', 'book:pane-bookmarks'],
  ['افتح لوحة الادوات', 'book:right-pane'], ['اقرا لي', 'book:read-aloud'], ['اقرا الملف بصوت', 'book:read-aloud'], ['وقف القراءة', 'book:read-aloud'],
  ['ابدا العرض', 'book:present'], ['اوصل جوالي', 'book:phone-remote'], ['التحكم من الجوال', 'book:phone-remote'], ['افتح الاعدادات', 'book:settings|page:'],
  ['حول التطبيق', 'book:about'], ['ابلغ عن مشكلة', 'book:report'], ['عندي اقتراح', 'book:ideas'], ['الجولة التعريفية', 'book:tour'], ['الاختصارات', 'book:shortcuts'],
  ['ارجع للرئيسية', 'book:home'], ['النسخ السابقة', 'book:versions'], ['دور الصفحات ثم احفظ', 'book:tool-organize+save'],
  // Tools AR
  ['اضغط الملف', 'book:tool-compress'], ['صغر حجم الملف', 'book:tool-compress'], ['ادمج الملفات', 'book:tool-combine'], ['حوله وورد', 'book:tool-export'],
  ['حول الملف الى اكسل', 'book:tool-export'], ['وقع', 'book:tool-fillSign'], ['وقع الملف', 'book:tool-fillSign'], ['عبي النموذج', 'book:tool-fillSign'],
  ['حط كلمة مرور', 'book:tool-protect'], ['شيل كلمة المرور', 'book:tool-protect'], ['احجب الاسماء', 'book:tool-redact'], ['قارن ملفين', 'book:tool-compare'],
  ['حول الصورة لنص', 'book:tool-ocr'], ['دور الصفحات', 'book:tool-organize'], ['احذف الصفحة ٣', 'book:tool-organize'], ['قسم الملف', 'book:tool-organize'],
  ['اضف ارقام الصفحات', 'book:tool-pageMarks'], ['حط علامة مائية', 'book:tool-pageMarks'], ['انشئ ملف جديد', 'book:tool-create'], ['اضف تعليق', 'book:tool-comment'],
  ['افتح المكتبة', 'book:tool-library'], ['المعالجة الدفعية', 'book:tool-batch'],
  // Settings EN
  ['turn on dark mode', 'book:theme-dark|setting:theme=dark'], ['switch to english', 'setting:lang=en'], ['change the language to arabic', 'setting:lang=ar'],
  ['make the icons bigger', 'setting:iconSize=large'], ['turn off animations', 'setting:reduceMotion=on'], ['reduce transparency', 'setting:reduceTransparency'],
  ['change the accent colour to green', 'setting:accent=green'], ['use the glass look', 'setting:look=glass'], ['turn off coloured icons', 'setting:icons=off'],
  ['open documents in new windows', 'setting:openIn=windows'], ['put the tabs under the toolbar', 'setting:tabPosition=toolbar'], ['show the tabs on the side', 'setting:tabPosition=side'], ["show me what's new", 'book:whats-new'], ['وش الجديد', 'book:whats-new'], ['خل التبويبات على الجنب', 'setting:tabPosition=side'], ['turn on night reading', 'setting:nightReading=on'],
  ['read right to left', 'setting:readingDirection=rtl'], ['hide the greeting', 'setting:greeting=off'], ['change my name', 'setting:userName'],
  ['show 50 recent files', 'setting:recentLimit=50'], ['turn off the ring', 'setting:ring=off'], ['make the ring bigger', 'setting:ringSize=large'],
  ['change the ring shortcut', 'setting:ringShortcut'], ['start zood at login', 'setting:background=on'], ['stop talking back', 'setting:talkBack=never'],
  ['turn off do it for me', 'setting:doForMe=off'], ['show the bubble', 'setting:bubble=on'], ['change the ask zood keys', 'setting:askKeys'],
  ['change the reading voice', 'setting:voice'], ['answer in english', 'setting:answerLanguage=en'], ['stop saving chats', 'setting:keepChats=off'],
  ['turn off autosave', 'setting:autosave=off'], ['autosave every minute', 'setting:autosaveMinutes=1|setting:autosave'], ['keep 20 versions', 'setting:versions=20'],
  ['turn off automatic updates', 'setting:checkUpdates=off'], ['check for updates', 'setting:checkNow|book:about|page:about'],
  ['open with the last files', 'setting:startWith=reopen'], ['open my last files at start', 'setting:startWith=reopen'], ['reopen my last files', 'setting:startWith=reopen'],
  ['open the last files when ZOOD starts', 'setting:startWith=reopen'], ['افتح آخر الملفات عند التشغيل', 'setting:startWith=reopen'], ['افتح آخر ملف عند التشغيل', 'setting:startWith=reopen'], ['رجع الملفات عند الفتح', 'setting:startWith=reopen'],
  ['default zoom fit page', 'setting:openZoom=fit-page'],
  ['remove the right click menu', 'setting:shellMenu=off'], ['turn off the explorer menu', 'setting:shellMenu=off'],
  ['change the tools on the ring', 'setting:ringTools'], ['change the drag key', 'setting:ringDragKey'],
  ['save results next to the original', 'setting:output=beside'], ['ask me where to save results', 'setting:output=ask'],
  ['change the output folder', 'setting:outputFolder|setting:output'], ['change the file names of results', 'setting:outputPattern'],
  ['make zood the default pdf app', 'setting:defaultApp'], ['change the ai model', 'setting:aiModel'], ['which model runs the ai', 'MODEL|setting:aiModel'],
  ['hide the recent files on home', 'setting:homeSections|setting:keepRecent'], ['show the tools on the home screen', 'setting:homeSections'],
  ['change the suggested prompts', 'setting:aiPrompts'], ['add my details', 'page:wallet|setting:wallet'], ['open my wallet', 'page:wallet|setting:wallet'],
  ['install a font', 'page:fonts|setting:fonts'], ['connect google drive', 'page:cloud|setting:cloud'], ['change a keyboard shortcut', 'page:shortcuts|setting:shortcuts|book:shortcuts'],
  ['clear recent files', 'setting:clearRecent'], ['delete chat history', 'setting:forgetChats'], ['reset all settings', 'setting:resetAll'],
  ['ai settings', 'page:ai'], ['open the privacy settings', 'page:history'],
  // Settings AR
  ['شغل الوضع الليلي', 'book:theme-dark|setting:theme=dark'], ['حول للانجليزي', 'setting:lang=en'], ['غير اللغة للعربي', 'setting:lang=ar'],
  ['كبر الايقونات', 'setting:iconSize=large'], ['طف الحركات', 'setting:reduceMotion=on'], ['غير لون التطبيق للاخضر', 'setting:accent=green'],
  ['افتح الملفات في نوافذ', 'setting:openIn=windows'], ['شغل القراءة الليلية', 'setting:nightReading=on'], ['شيل الترحيب', 'setting:greeting=off'],
  ['طف الحلقة', 'setting:ring=off'], ['كبر الحلقة', 'setting:ringSize=large'], ['غير اختصار الحلقة', 'setting:ringShortcut'],
  ['شغل زود مع تشغيل الجهاز', 'setting:background=on'], ['لا ترد بالصوت', 'setting:talkBack=never'], ['اظهر الفقاعة', 'setting:bubble=on'],
  ['غير الصوت', 'setting:voice'], ['رد علي بالانجليزي', 'setting:answerLanguage=en'], ['طف الحفظ التلقائي', 'setting:autosave=off'],
  ['طف التحديث التلقائي', 'setting:checkUpdates=off'], ['دور على تحديثات', 'setting:checkNow|page:about'],
  ['شيل الادوات من قائمة الزر الايمن', 'setting:shellMenu=off'], ['غير ادوات الحلقة', 'setting:ringTools'], ['احفظ النتائج جنب الملف الاصلي', 'setting:output=beside'],
  ['خل زود البرنامج الافتراضي للبي دي اف', 'setting:defaultApp'], ['غير نموذج الذكاء الاصطناعي', 'setting:aiModel'], ['اضف بياناتي', 'page:wallet|setting:wallet'],
  ['امسح الملفات الاخيرة', 'setting:clearRecent'], ['احذف المحادثات', 'setting:forgetChats'], ['اعدادات الذكاء الاصطناعي', 'page:ai'],
  ['غير الاوامر اللي تطلع كازرار', 'setting:menuBarItems'], ['غير ادوات الشريط الجانبي', 'setting:sidebarTools|page:home'],
  // Questions must not act
  ['how do I compress a file?', 'book:tool-compress'], ['what does night reading do?', 'MODEL'], ['كيف ادمج ملفين؟', 'MODEL'], ['وش يسوي الحجب؟', 'MODEL'],
  ['open the contract from yesterday', 'MODEL'], ['print my name in bold', 'MODEL'],
];

export const FRESH: Array<[string, string]> = [
  ['switch the menu to custom', 'setting:menuBar=custom'], ['i want all the commands as buttons', 'setting:menuBar=all'], ['go back to normal menus', 'setting:menuBar=menus'],
  ['رجع القوائم العادية', 'setting:menuBar=menus'], ['خل كل الاوامر ظاهرة', 'setting:menuBar=all'], ['bring back the classic menu', 'setting:menuBar=menus'],
  ['please save it', 'book:save'], ['save my work', 'book:save'], ['احفظ التغييرات', 'book:save'], ['print the document', 'book:print'], ['ابي اطبع', 'book:print'],
  ['close this pdf', 'book:close'], ['undo the last thing', 'book:undo'], ['zoom in a bit', 'book:zoom-in'], ['make the text bigger', 'book:zoom-in'], ['go to the first page', 'book:goto|MODEL'],
  ['jump to page 40', 'book:goto#40'], ['take me home', 'book:home'], ['show the page thumbnails', 'book:left-pane'], ['open the bookmarks panel', 'book:pane-bookmarks'],
  ['shrink this pdf', 'book:tool-compress'], ['reduce the pdf size', 'book:tool-compress'], ['قلل حجم الملف', 'book:tool-compress'], ['put these files together', 'book:tool-combine|MODEL'],
  ['turn this into a word document', 'book:tool-export'], ['save it as excel', 'book:tool-export'], ['حوله لملف وورد', 'book:tool-export'], ['put my signature on it', 'book:tool-fillSign'],
  ['lock it with a password', 'book:tool-protect'], ['unlock this pdf', 'book:tool-protect'], ['افتح قفل الملف', 'book:tool-protect'], ['hide the phone numbers', 'book:tool-redact|MODEL'],
  ['remove page 2', 'book:tool-organize'], ['rotate this page', 'book:tool-organize'], ['split it into two files', 'book:tool-organize'], ['number the pages', 'book:tool-pageMarks'],
  ['stamp a watermark', 'book:tool-pageMarks'], ['make a new blank pdf', 'book:tool-create'], ['recognize the text in this scan', 'book:tool-ocr'], ['what changed between the two versions', 'book:tool-compare|MODEL'],
  ['go dark', 'setting:theme=dark|book:theme-dark'], ['night mode please', 'setting:theme=dark|book:theme-dark'], ['خل الشاشة فاتحة', 'setting:theme=light|book:theme-light'],
  ['english please', 'setting:lang=en'], ['خل التطبيق عربي', 'setting:lang=ar'], ['smaller icons', 'setting:iconSize=small'], ['صغر الايقونات', 'setting:iconSize=small'],
  ['make it purple', 'setting:accent=purple'], ['stop the animations', 'setting:reduceMotion=on'], ['open new files in tabs', 'setting:openIn=tabs'],
  ['show two pages at once', 'book:layout-two|setting:pageLayout=two'], ['disable the ring', 'setting:ring=off'], ['hide the floating bubble', 'setting:bubble=off'],
  ['dont talk to me', 'setting:talkBack=never'], ['speak your answers', 'setting:talkBack'], ['remove zood from the right click menu', 'setting:shellMenu=off'],
  ['add the quick tools to right click', 'setting:shellMenu=on'], ['change what is on the ring', 'setting:ringTools'], ['put results in the same folder', 'setting:output=beside'],
  ['use a bigger ai model', 'setting:aiModel'], ['update zood', 'setting:checkNow|book:about'], ['where are my saved details', 'page:wallet|setting:wallet'],
  ['turn on autosave', 'setting:autosave=on'], ['save every 5 minutes', 'setting:autosaveMinutes=5|setting:autosave'], ['forget my recent files', 'setting:clearRecent|setting:keepRecent'],
  ['change the menu bar', 'setting:menuBar'], ['customize the toolbar', 'setting:menuBar|setting:menuBarItems|MODEL'], ['غير شريط القوائم', 'setting:menuBar'],
];

/**
 * Requests for something no setting does, in words a setting also has ("files", "email", "last"): each is the
 * models' or a tool's to do, never a setting changed or offered.
 */
export const SOMETHING_ELSE: readonly string[] = [
  // Words asked for, that share one with a setting ("start with", "list", فتح, تكلم).
  'start with the first point and explain it', 'make a list of what is done and what is not', 'تكلم عن الحرب العالمية الأولى', 'معلومات عن فتح مكة', 'حدثني عن معركة بدر', 'سو لي جدول بالفواتير',
  'send this file to Ahmed by email', 'email this to Ahmed', 'send the last file to Sara', 'forward this email to my manager',
  'share this file with the team', 'send a message to Omar on WhatsApp', 'message Khalid that I am late', 'reply to Sara and say thank you',
  'open the last file', 'open my recent file', 'open the last document I worked on', 'open the invoice from yesterday',
  'tidy my downloads by type', 'sort my downloads by date', 'organize my desktop by month', 'clean up my downloads folder',
  'put the files back as they were', 'put the tidied files back where they were', 'return the files to where they were', 'undo the tidy',
  'move these files to my documents', 'copy this file to the desktop', 'rename this file to Contract', 'delete the last file',
  'remember that my national ID is 1012345678', 'remember my phone number is 0500000000', 'note that the meeting is on Sunday',
  'call Ahmed', 'book a meeting with Sara tomorrow', 'remind me to call the bank', 'pay this invoice', 'order a new keyboard', 'upload this file to OneDrive', 'download this file again',
  'أرسل هذا الملف لأحمد بالإيميل', 'ارسل الملف لمحمد', 'ابعث الملف لسارة', 'أرسل آخر ملف للمدير', 'حوّل الإيميل هذا للمدير', 'شارك الملف مع الفريق',
  'أرسل رسالة لعمر على الواتساب', 'رد على سارة وقل شكرا', 'افتح آخر ملف', 'افتح لي آخر ملف اشتغلت عليه', 'افتح الملف الأخير', 'افتح فاتورة أمس',
  'رتب التنزيلات حسب النوع', 'رتب ملفات سطح المكتب حسب التاريخ', 'نظف مجلد التنزيلات', 'رجع الملفات مثل ما كانت', 'رجّع الملفات مكانها', 'رجع الملفات زي أول',
  'انقل هذه الملفات للمستندات', 'انسخ الملف لسطح المكتب', 'غير اسم الملف إلى عقد', 'احذف آخر ملف',
  'احفظ أن رقم هويتي 1012345678', 'تذكر أن رقم جوالي 0500000000', 'سجل عندك أن الاجتماع يوم الأحد',
  'اتصل بأحمد', 'احجز موعد مع سارة بكرة', 'ذكرني أكلم البنك', 'ادفع الفاتورة', 'اطلب لوحة مفاتيح جديدة', 'ارفع الملف على ون درايف', 'نزل الملف مرة ثانية',
  // Written after the rule, to see what it had not been shown.
  'can you send the pdf to HR', 'text my wife I will be late', 'show me the last pdf I opened', "open yesterday's report", 'open the file I closed', 'reopen the last document',
  'find my last invoice', 'put everything back the way it was', 'undo what you did to my files', 'restore my files', 'make a copy of this file', 'save this file to my desktop',
  'remember I am allergic to nuts', 'set a timer for 10 minutes', 'turn off bluetooth', 'lock my computer', 'sign me out of outlook', 'attach the file to an email', 'open whatsapp',
  'وصل الملف لمحمد', 'ودي الملف لأحمد', 'عطني آخر ملف', 'فضي مجلد التنزيلات', 'رجع كل شي مثل ما كان', 'رجع اللي سويته في الملفات', 'استرجع الملف', 'اقفل الجهاز', 'افتح الاوتلوك', 'ارفق الملف في ايميل', 'صور الشاشة',
  // The checker's (2026-12-31): six of these were still taken for a setting.
  'a polite sentence to tell my manager the report is ready', 'tell Ahmed the files are ready', 'show me my recent emails', 'reset my password for the bank',
  'change the language of this email to Arabic', 'غير لغة هذا الإيميل للعربي', 'clear my recent emails', 'change my password on Outlook', 'make the font of this email bigger', 'خل الخط أكبر في الرسالة',
  // Text to be written or worked on (the tester, 2026-12-31): "start with an introduction" opened the setting for how ZOOD starts, the rest were offered one.
  'start with an introduction', 'start with a joke', 'turn this into past tense: I send the file', 'order these numbers: 3 1 2', 'sort these names: Sara, Ali, Omar', 'add a closing line here', 'add a conclusion', 'make a plan for my day', 'make this into bullet points',
  'ضيف مقدمة لهذا التقرير', 'ابدأ بمقدمة قصيرة', 'رتب هذه الأرقام: ٣ ١ ٢', 'حول هذه الجملة للماضي: أرسل الملف', 'ضيف خاتمة', 'سو لي خطة ليومي',
  // Another program's, or the computer's own (the third judge, 2026-12-31): "open a new window in Excel" set how ZOOD opens files, and
  // "switch to the English keyboard" its language. The second line of each language was written after, by hand, to see what the rule misses.
  'switch to the English keyboard', 'open a new window in Excel', 'set my status to away in Teams', 'show the sidebar in Outlook', 'make the picture in this email bigger', 'book me a table at the restaurant',
  'open a new tab in Chrome', 'change the background in PowerPoint to dark', 'turn on dark mode in WhatsApp', 'make the text bigger in Word', 'reset the router settings', 'turn off the wifi', 'change my desktop wallpaper', 'change the keyboard language to Arabic', 'use dark mode on YouTube', 'zoom in on the picture in this email', 'open Outlook settings', 'close the tabs in Safari', 'who wrote the book of songs',
  'حوّل الكيبورد للعربي', 'غير خلفية البوربوينت للون داكن', 'رجّع إعدادات الراوتر الافتراضية', 'كبّر الصورة في الإيميل', 'صوتي تعبان وش أشرب', 'من كتب كتاب الأيام', 'افتح نافذة جديدة في الإكسل',
  'غير لغة لوحة المفاتيح للإنجليزي', 'شغل الوضع الداكن في الواتساب', 'كبر الخط في الوورد', 'افتح تبويب جديد في كروم', 'غير خلفية الجهاز', 'افتح إعدادات الأوتلوك', 'طف البلوتوث', 'مين كتب هذا الكتاب', 'بطني يوجعني وش آكل',
  // A word that is in none of ZOOD's settings, in requests that name no other program (`vocabulary.ts`). Written by hand, to try the rule.
  'turn the brightness down', 'mute the call', 'change my ringtone', 'change the theme in VS Code', 'reset my iPhone', 'the text on this website is tiny', 'clear my browser history', 'remove the background from this photo', 'change language in Duolingo', 'start with a question about sales', 'hide the desktop icons', 'switch windows to dark mode', 'update Windows', 'open two windows side by side',
  'خفف سطوع الشاشة', 'غير توقيع الإيميل', 'وين أقرب صيدلية', 'بدل لغة الجوال', 'ابدأ بسؤال عن المبيعات', 'امسح سجل المتصفح', 'غير نغمة الجوال',
  'wake me up at 6', 'set a reminder for 5 pm to send the report', 'نبهني الساعة خمس', 'صحني الساعة ست', 'ذكرني بعد ساعة',
  'get this file to Ahmed', 'وصّل الملف لأحمد', 'عطه الملف', 'بلغ أحمد إن الملفات جاهزة', 'وريني آخر الإيميلات', 'غير كلمة المرور حقت البنك',
];

/** Settings asked for loosely: with what people say around a request, or a slip of the finger. Each still finds its setting. */
export const OWN_WAY: ReadonlyArray<readonly [string, string]> = [
  ['can you please make the whole app dark, my eyes hurt', 'theme'], ['switch to drak mode', 'theme'], ['I would like the app in Arabic please', 'lang'], ['bigger icons', 'iconSize'], ['turn off the glow', 'glow'], ['speak the answers aloud', 'talkBack'],
  ['change your voice', 'voice'], ['reduce motion', 'reduceMotion'], ['where can I change the language?', 'lang'], ['open the privacy settings', 'page'],
  ['خل التطبيق داكن عشان عيوني توجعني', 'theme'], ['غير الثيم لو سمحت', 'theme'], ['لا تتكلم', 'talkBack'], ['غير الصوت', 'voice'], ['افتح الملفات في نفس النافذة', 'openIn'], ['ابغى البرنامج بالإنجليزي', 'lang'],
];
