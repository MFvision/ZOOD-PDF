import { normalize } from '../ai/chat/commands';
import { translate } from '../i18n/messages';
import type { TKey } from '../i18n/messages';
import { BOOK_WORDS, TOOL_WORDS } from './book';
import { SETTINGS_BOOK, choiceNames } from './settingsBook';

/**
 * The words Ask ZOOD's settings and commands are spoken of with. A request
 * is about one of them only when all of it is: "change the theme in VS
 * Code", "reset my iPhone" and «وين أقرب صيدلية» each hold a setting's
 * word, and one that no setting of ZOOD's has. Naming the other programs
 * (`elsewhere.ts`) is a list that never ends; this one does (2026-12-31).
 */

/** Said around any request, in the many ways there are to ask. */
const AROUND = new Set(
  (
    'a an the this that these those it its is are be am was were do does did done can could would will shall should may might must have has had having get gets got getting let lets make makes made making want wants need needs like likes love prefer try trying going go goes went come comes ' +
    'i me my mine myself you your yours we us our he she they them their there here where when while what which who why how if then than so as at by for from in into of off on onto out over to up down under with without about around after before again also and or but not no yes ' +
    'please pls thanks thank thankyou hey hi hello ok okay zood just only really very too much many more most less least bit little lot some any all every each both other another one two three four five six seven eight nine ten first last next same ' +
    'always never sometimes now today later everything anything fewer yesterday yesterdays tomorrow instead back away automatically quickly easily always normally usually by default myself actually maybe ' +
    'turn turned switch switched put set sets setting settings change changed adjust edit choose pick select use using used enable enabled disable disabled activate deactivate show shows showing shown hide hidden display see look looks looking stop start starts started begin keep keeps leave remove add bring give take move open opens opened close closes restore reset customize customise configure control fix allow allows ask asks asking tell tells find ' +
    'dont don doesnt doesn didnt didn isnt isn cant won wont im i\'m ive id ill t s re ve ll d m ' +
    'app application privacy hurt hurts tired program software thing things stuff way option options preference preferences feature mode page place side part kind type level size amount number value work works working happen happens problem ' +
    'big bigger biggest small smaller smallest large larger largest tiny huge high higher low lower long longer short shorter wide wider narrow fast faster slow slower loud louder quiet quieter light lighter dark darker bright brighter new newer old older good better best bad easy easier hard nice clear clearer simple normal different comfortable annoying read reading eyes eye night day evening morning screen whole entire left right top bottom middle center ' +
    'ابي ابغي ابغى اريد اريدك ابيك ابغاك بغيت ودي احتاج ممكن تقدر اقدر يمكن لو سمحت سمحتي من فضلك فضلا رجاء شكرا مشكور يعطيك العافيه هلا مرحبا السلام عليكم يا زود طيب اوكي تمام بس فقط جدا مره مرا شوي شويه كثير اكثر اقل كل كله كلها بعض اي ايش وش شو ما ماذا هل كيف وين اين متي ليش لماذا مين هذا هذه هذي ذا ذي هنا هناك الحين الان اليوم امس بكره دايم دايما دائما ابدا احيانا بعدين قبل بعد عند عشان علشان لان اذا لما مع في علي على عن الي الى من ل ب ك و او ولا لا مو مب مش غير الا انا انت احنا هو هي هم نحن اللي الي التي الذي كان يكون تكون يصير صار ' +
    'غير غيري بدل عدل اضبط حول خل خلي خليه خليها اجعل حط ضع شغل شغلي فعل طف طفي اطفي وقف اوقف الغ الغي عطل شيل ازل احذف امسح اظهر اخف اخفي ورني وريني اعرض افتح افتحلي سكر اقفل قفل رجع ارجع اضف ضيف زيد زود قلل صغر كبر نقص ارفع نزل اختر اختار ابدا ابدي استخدم اسمح خصص حرك انقل دور جيب سو سوي اعمل ' +
    'تطبيق برنامج شي شيء اشياء طريقه خيار خيارات اعداد اعدادات ضبط وضع نوع حجم رقم مكان جهه جنب يمين يسار فوق تحت وسط شاشه كبير اكبر صغير اصغر طويل قصير سريع اسرع بطي بطيء ابطا عالي اعلي واطي منخفض اوضح واضح جديد جديده قديم قديمه احسن افضل حلو عادي مختلف نفس ثاني ثانيه اول اخر واحد واحده اثنين ثنتين عيوني عيني عين ليل الليل نهار صباح مساء تلقائي تلقائيا لوحده اقرا قراءه مشكله يشتغل توجعني تعبانه'
  ).split(/\s+/),
);

/** What is thought of a thing, or how it came out: said of any setting, and never the thing itself. */
export const JUDGED =
  'wrong wrongly incorrect incorrectly mistake misspelled misspelt spelled spelt spelling written broken ugly silly childish boring confusing distracting disturbing irritating useless pointless awful terrible horrible weird strange fancy cute dull dizzy constantly forever completely totally ' +
  'غلط خطا خاطي غلطان مكتوب مزعج مزعجه ازعاج قبيح قبيحه شين شينه بايخ بايخه ممل ممله كئيب كئيبه يلخبط ملخبط زحمه غريب غريبه سخيف سخيفه مره حيل واجد ابدا نهائيا';

/**
 * Words that belong to a setting only beside the word that says which: "the
 * gold theme" is a look and "the gold price" is not, "right alt" is a key
 * when a shortcut or a key is spoken of, "a woman's voice" is a voice.
 */
const BESIDE: ReadonlyArray<readonly [RegExp, Set<string>]> = [
  [
    /\b(?:themes?|looks?|colou?rs?|accent|icons?|styles?|skins?|app|interface|zood|palette)\b|(?:^| )(?:ال|لل|بال)?(?:ثيم|ثيمات|شكل|مظهر|لون|الوان|ايقونات|ستايل|تطبيق|برنامج|واجهه)(?= |$)/,
    new Set(
      'gold golden silver bronze copper navy blue red green yellow orange purple violet pink brown beige cream ivory grey gray black white teal turquoise cyan magenta maroon olive sky emerald ruby sand warm cool cold pastel colourful colorful ' .concat(
        'ذهبي ذهبيه فضي فضيه برونزي كحلي ازرق زرقا زرقاء احمر حمرا حمراء اخضر خضرا خضراء اصفر صفرا صفراء برتقالي بنفسجي موف وردي زهري بني بيج عاجي رمادي رصاصي اسود سودا سوداء ابيض بيضا بيضاء تركواز سماوي زيتي عنابي').split(/\s+/),
    ),
  ],
  [
    /\b(?:shortcuts?|hot ?keys?|keys?|tap|double tap|press|hold|ask)\b|(?:^| )(?:ال|لل|بال)?(?:اختصار|اختصارات|زر|مفتاح|ازرار|ضغطه|نقره)(?= |$)/,
    new Set('alt option ctrl control shift cmd command windows win fn function caps capslock tab space spacebar enter escape esc key button combination double الت كنترول كونترول شفت كوماند اوبشن مسافه تاب مرتين'.split(/\s+/)),
  ],
  [
    /\b(?:voices?|speak|speaks|speaking|reads?|reading|talks?|talking)\b|(?:^| )(?:ال|بال|ب)?(?:صوت|صوتك|صوته|اصوات)(?= |$)/,
    new Set('woman womans women female lady girl man mans men male boy guy deep deeper natural human robot robotic accent حرمه امراه انثي بنت نسائي رجال رجل ذكر ولد رجالي طبيعي'.split(/\s+/)),
  ],
];

/** A word without what is joined to it, roughly: enough to know "tabs" for "tab" and «للتبويبات» for «تبويب». */
function stem(word: string): string {
  if (/[a-z]/.test(word)) return word.length > 3 ? word.replace(/ies$/, 'y').replace(/(?:s|er|est|ing|ed|e)$/, '') : word;
  const bare = word.length > 4 ? word.replace(/^(?:وال|بال|فال|كال|لل|ال)/, '') : word.replace(/^ال(?=..)/, '');
  return bare.replace(/^[وبلف](?=\S{4})/, '').replace(/(?:هم|ها|ات|ين|ون|ه|ي|ك)$/, '');
}

const wordsIn = (text: string) =>
  normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !/^\p{N}+$/u.test(word));

let known: Set<string> | null = null;
function vocabulary(): Set<string> {
  if (known) return known;
  known = new Set([...AROUND, ...JUDGED.split(/\s+/)].flatMap((word) => [word, stem(word)]));
  const add = (text: string) => wordsIn(text).forEach((word) => known!.add(word).add(stem(word)));
  for (const entry of SETTINGS_BOOK) {
    [...entry.names, translate('en', entry.label as TKey), translate('ar', entry.label as TKey)].forEach(add);
    (entry.choices ?? []).flatMap(choiceNames).forEach(add);
  }
  [...Object.values(BOOK_WORDS), ...Object.values(TOOL_WORDS)].forEach((text) => add(String(text)));
  return known;
}

/** One letter wrong, missing, doubled or swapped: a slip of the finger, or of the hearing. */
function nearly(one: string, other: string): boolean {
  if (Math.abs(one.length - other.length) > 1) return false;
  let at = 0;
  while (at < one.length && one[at] === other[at]) at += 1;
  const [a, b] = [one.slice(at), other.slice(at)];
  return a.slice(1) === b.slice(1) || a === b.slice(1) || a.slice(1) === b || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2));
}

/** The words of a request that nothing in ZOOD is called by, nor said around it. */
export function strangeWords(words: string): string[] {
  const have = vocabulary();
  const said = wordsIn(words.slice(0, 400)).slice(0, 40);
  const whole = said.join(' ');
  const beside = BESIDE.filter(([which]) => which.test(whole)).map(([, its]) => its);
  return said.filter((word) => {
    if (beside.some((its) => its.has(word) || its.has(word.replace(/^(?:ال|لل|ل|ب|بال)/, '')))) return false;
    // «فاتحة» is «فاتح», though its «ف» reads as "then".
    if (have.has(word) || have.has(stem(word)) || (/[ء-ي]ه$/.test(word) && have.has(word.slice(0, -1)))) return false;
    // «أغير», «تغير»: a verb with who does it in front.
    if (/^[اتين][ء-ي]{3,}$/.test(word) && (have.has(word.slice(1)) || have.has(stem(word.slice(1))))) return false;
    if (word.length < 4) return true;
    // Four letters are too few to forgive a wrong one ("mute", "note", "movie" for "move"): only the same four, out of order.
    const letters = [...word].sort().join('');
    for (const one of have)
      if (one.length > 3 && nearly(word, one) && (Math.min(word.length, one.length) > 4 || [...one].sort().join('') === letters)) return false;
    return true;
  });
}
