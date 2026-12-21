import type { Plugin } from 'vite';

/**
 * EmbedPDF's own interface in Warraq's language, where its code writes
 * English instead of asking its translations.
 *
 * EmbedPDF 2.15.1 (MIT, © 2025 CloudPDF) translates most of its interface
 * through its i18n plugin, and Warraq adds Arabic there (`src/embed/
 * embedLanguage.ts`). A few strings are written into its code: its loading
 * screens, the text-style buttons' tooltips, the search panel's unnamed
 * next and previous buttons, the colours of a signature, the options a new
 * list field starts with. Those are replaced here, in its bundle, as it is
 * built into Warraq: each English literal becomes a lookup of the string in
 * Warraq's table for the language on screen (`globalThis.__warraqEmbedStrings`,
 * set by `setEmbedStrings`), English when there is none.
 *
 * Why here and not `pnpm patch`: EmbedPDF ships its viewer as one minified
 * file of three lines, so a patch of it is two copies of a 1.1 MB line; the
 * list below says what changes and why, one string at a time. Every
 * replacement must match exactly as often as it says, or the build fails —
 * a new EmbedPDF is checked, never silently half-patched. The licence and
 * copyright notice of the bundle are untouched and ship in
 * `licenses/THIRD-PARTY-LICENSES.md`.
 */

/** The global Warraq's page sets to its table of these strings (`src/embed/embedLanguage.ts`). */
export const STRINGS_GLOBAL = '__warraqEmbedStrings';

/** An English string, looked up in Warraq's table when the page runs. */
const say = (english: string) =>
  `(globalThis.${STRINGS_GLOBAL}?.[${JSON.stringify(english)}]??${JSON.stringify(english)})`;

export interface EmbedPatch {
  /** What it fixes. */
  why: string;
  find: string;
  replace: string;
  /** How many times `find` occurs in the bundle (default 1). */
  count?: number;
}

/** Every English string the patches look up: Warraq's Arabic table must have each one. */
export const HARD_CODED_STRINGS: string[] = [];

function sayAll(strings: string[]): (english: string) => string {
  HARD_CODED_STRINGS.push(...strings.filter((s) => !HARD_CODED_STRINGS.includes(s)));
  return (english) => {
    if (!strings.includes(english)) throw new Error(`not listed: ${english}`);
    return say(english);
  };
}

const t = sayAll([
  'Initializing PDF engine...',
  'Initializing plugins...',
  'Previous result',
  'Next result',
  'Align left',
  'Align center',
  'Align right',
  'Align top',
  'Align middle',
  'Align bottom',
  'Bold',
  'Italic',
  'Left',
  'Center',
  'Right',
  'Attachment',
  'Captured PDF area',
  'Black',
  'Blue',
  'Red',
  'Option 1',
  'Option 2',
  'Option 3',
  'Option ',
  'Set zoom',
  '(no date)',
  'Guest',
  'transparent',
  'px',
]);

/**
 * The global Warraq's page sets to a function that stands a just-placed
 * signature picture upright on a turned page (`src/embed/turnSelected.ts`).
 */
export const UPRIGHT_GLOBAL = '__warraqEmbedUpright';

/**
 * The method Warraq puts on the viewer's selection plugin, asked when a
 * letter is clicked with Shift held (`src/embed/extendSelection.ts`).
 */
export const EXTEND_METHOD = '__warraqExtend';

/**
 * The method the patched viewer asks, on its selection plugin, which letter
 * a press on text or a move of a drag means (`src/embed/extendSelection.ts`).
 */
export const NEAR_METHOD = '__warraqNear';

/** The global holding the locale dates are written in (`src/embed/embedLanguage.ts`). */
export const LOCALE_GLOBAL = '__warraqEmbedLocale';

/** A string property turned into a getter, so it is looked up when read, not once when the bundle loads. */
const getter = (key: string, english: string) => `get ${key}(){return ${t(english)}}`;

/** In a form field's fill view: whether its text has letters PDFium's field fonts cannot draw. */
const OWN_TEXT = '/[^\\u0000-\\u00ff]/.test(String(u.current?.value??"")+String(t?.field?.value??""))';

/** …and whether it is written right to left (Arabic, Hebrew), so it starts at the field's right edge. */
const RTL_TEXT = '/[\\u0590-\\u08ff]/.test(String(u.current?.value??"")+String(t?.field?.value??""))';

/**
 * In a drop-down's fill view (`m` is the chosen option's words, `a` the
 * field): whether PDFium's picture of the field shows something else — the
 * value the form stores for the option, or nothing at all for words its
 * field fonts cannot draw.
 */
const OWN_OPTION = '(!!m[0]&&(m[0]!==a.value||/[^\\u0000-\\u00ff]/.test(m[0])))';

export const EMBED_PATCHES: EmbedPatch[] = [
  {
    why: 'its loading screens',
    find: 'text:"Initializing PDF engine..."',
    replace: `text:${t('Initializing PDF engine...')}`,
  },
  {
    why: 'its loading screens',
    find: 'text:"Initializing plugins..."',
    replace: `text:${t('Initializing plugins...')}`,
  },
  {
    why: 'the search panel: its previous and next buttons are icons with no name at all',
    find: 'j(zb,{onClick:function(){null==i||i.previousResult()}}',
    replace: `j(zb,{"aria-label":${t('Previous result')},tooltip:${t('Previous result')},onClick:function(){null==i||i.previousResult()}}`,
  },
  {
    why: 'the search panel: its previous and next buttons are icons with no name at all',
    find: 'j(zb,{onClick:function(){null==i||i.nextResult()}}',
    replace: `j(zb,{"aria-label":${t('Next result')},tooltip:${t('Next result')},onClick:function(){null==i||i.nextResult()}}`,
  },
  ...(['Align left', 'Align center', 'Align right', 'Align top', 'Align middle', 'Align bottom', 'Bold', 'Italic'] as const).map(
    (english): EmbedPatch => ({
      why: "the text-style buttons' tooltips",
      find: `title:"${english}"`,
      replace: `title:${t(english)}`,
    }),
  ),
  ...(['Left', 'Center', 'Right'] as const).map(
    (english): EmbedPatch => ({
      why: 'the names of the text alignments',
      find: `label:"${english}",css:"${english.toLowerCase()}"`,
      replace: `${getter('label', english)},css:"${english.toLowerCase()}"`,
    }),
  ),
  {
    why: "the Insert toolbar's attachment button, which has a label and no translation key",
    find: 'label:"Attachment",icon:"paperclip"',
    replace: `${getter('label', 'Attachment')},icon:"paperclip"`,
  },
  {
    why: "the screenshot preview's picture",
    find: 'alt:"Captured PDF area"',
    replace: `alt:${t('Captured PDF area')}`,
  },
  ...(
    [
      ['Black', '#000000'],
      ['Blue', '#597ce2'],
      ['Red', '#e44234'],
    ] as const
  ).map(
    ([english, value]): EmbedPatch => ({
      why: "the signature pen's colours",
      find: `{name:"${english}",value:"${value}"}`,
      replace: `{${getter('name', english)},value:"${value}"}`,
    }),
  ),
  // The owner, 2026-12-21: "before adding my signature, it doesn't give me a
  // tool to edit the signature angle". EmbedPDF turns its own rotate handle
  // off for a placed signature, drawn or pictured, and on for every other
  // stamp and ink; the handle, its snapping at the quarter turns and the
  // rotated appearance it writes are its own, already there.
  {
    why: 'a placed signature (typed or a picture) can be turned, like any other stamp',
    find: 'name:"Signature Stamp",labelKey:"signature.stamp",categories:["annotation","signature","insert"],matchScore:()=>0,interaction:{exclusive:!0,cursor:"copy",isDraggable:!0,isResizable:!0,isRotatable:!1,',
    replace:
      'name:"Signature Stamp",labelKey:"signature.stamp",categories:["annotation","signature","insert"],matchScore:()=>0,interaction:{exclusive:!0,cursor:"copy",isDraggable:!0,isResizable:!0,isRotatable:!0,',
  },
  {
    why: 'a placed signature (drawn) can be turned, like any other ink',
    find: 'matchScore:e=>e.type===$t.INK&&"Signature"===e.subject?20:0,interaction:{exclusive:!0,cursor:"copy",isDraggable:!0,isResizable:!0,isRotatable:!1,',
    replace:
      'matchScore:e=>e.type===$t.INK&&"Signature"===e.subject?20:0,interaction:{exclusive:!0,cursor:"copy",isDraggable:!0,isResizable:!0,isRotatable:!0,',
  },
  {
    // On a page stored turned (/Rotate 90, a scan), EmbedPDF makes a typed or
    // pictured signature already turned back upright, and its engine then
    // draws the picture into the wrong box: the signature was an empty frame
    // on the page and in the saved file (found 2026-12-21, checked in another
    // reader). Made unturned it draws properly, so it is made that way and
    // turned upright a moment later by the same change its handle makes.
    why: 'a typed or pictured signature placed on a turned page was blank',
    find: '(null==(l=c.behavior)?void 0:l.insertUpright)&&(p=nu(p,r,!1)),p=ou(p,i),n(p,{data:d.imageData}),t(null)',
    replace:
      'p=ou(p,i),n(p,{data:d.imageData}),(null==(l=c.behavior)?void 0:l.insertUpright)&&r&&' +
      `setTimeout(()=>{var e;null==(e=globalThis.${UPRIGHT_GLOBAL})||e(p.id,r)},0),t(null)`,
  },
  {
    why: 'a signature can be saved without initials: Save stayed grey, with no word why, until both were drawn',
    find: 'K=P&&(!d||R),V=[{id:"draw"',
    replace: 'K=P,V=[{id:"draw"',
  },
  ...(['Option 1', 'Option 2', 'Option 3'] as const).map(
    (english): EmbedPatch => ({
      why: 'the options a new drop-down or list field starts with',
      find: `{label:"${english}",`,
      replace: `{${getter('label', english)},`,
      count: 4,
    }),
  ),
  {
    why: 'an option added to a list field',
    find: 'label:"Option ".concat(',
    replace: `label:${t('Option ')}.concat(`,
  },
  {
    why: "the zoom field's name",
    find: '"aria-label":"Set zoom"',
    replace: `"aria-label":${t('Set zoom')}`,
  },
  {
    why: 'a comment with no date, in the comments sidebar',
    find: 'return"(no date)"',
    replace: `return${t('(no date)')}`,
  },
  {
    why: 'a comment with no date, in the comments sidebar',
    find: '"string"==typeof e?e:"(no date)"',
    replace: `"string"==typeof e?e:${t('(no date)')}`,
  },
  {
    why: "a comment's date, which was always written the American way",
    find: 'toLocaleDateString("en-US",',
    replace: `toLocaleDateString(globalThis.${LOCALE_GLOBAL}??"en-US",`,
  },
  {
    why: 'a comment with no author, in the comments sidebar',
    find: 'author||"Guest"',
    replace: `author||${t('Guest')}`,
    count: 3,
  },
  {
    why: "the stroke width's unit, after its number",
    find: 'Be(sk,{children:[u,null!==(r=a.unit)&&void 0!==r?r:""]})',
    replace: `Be(sk,{children:[u,null!==(r=a.unit)&&void 0!==r?("px"===r?${t('px')}:r):""]})`,
  },
  {
    why: "the colour swatches' tooltip for no colour",
    find: 'j("button",{title:t,class:"border-border-strong h-5 w-5',
    replace: `j("button",{title:"transparent"===t?${t('transparent')}:t,class:"border-border-strong h-5 w-5`,
  },
  {
    // PDFium draws a filled field's look with the field's own font, usually
    // Helvetica, which has no Arabic: the moment the person left a field they
    // had typed Arabic into, the page showed it empty (First Five, 2026-10-31;
    // seen again 2026-11-15). The file itself was right, redrawn on save by
    // `forms.fix_appearances`. While a field holds text outside Latin-1 (in
    // `u`, its text box, or in `t.field`, the value the file holds: the box
    // empties for a moment while the value is on its way to the file), that box
    // stays on screen in place of PDFium's picture, with a thin frame where
    // the picture drew the field's own, and Arabic starts at the right.
    why: 'Arabic typed into a form field vanished from the page once the field was left',
    find: 'visibility:c?"hidden":"visible"}}),Be("div",{style:{position:"absolute",inset:0,zIndex:1,opacity:c?1:0}',
    replace:
      `visibility:c||${OWN_TEXT}?"hidden":"visible"}}),` +
      `Be("div",{style:{position:"absolute",inset:0,zIndex:1,opacity:c||${OWN_TEXT}?1:0,boxShadow:!c&&${OWN_TEXT}?"inset 0 0 0 1px rgba(0,0,0,.4)":"none",direction:${RTL_TEXT}?"rtl":"ltr"}`,
  },
  {
    // EmbedPDF shows a drop-down as PDFium's picture of the field with an
    // unseen list over it, and has that picture drawn from the field's value.
    // An option that says "Finance" and stores FIN showed FIN once chosen,
    // and an Arabic option showed nothing: PDFium's field fonts have no
    // Arabic (the owner's HR forms, 2026-12-21: "when you select it, it does
    // not work"). While the picture cannot be right, the list itself is
    // shown over it, saying the words chosen in the field's own size and
    // colour, Arabic from the right. The saved file is put right by the
    // core (`forms.fix_appearances`).
    why: 'a drop-down showed the stored value of the option chosen, or nothing for an Arabic one',
    find: 'onChange:h,onBlur:i,style:{...Gf,opacity:0},children:l.map(',
    replace:
      `onChange:h,onBlur:i,style:${OWN_OPTION}?{...Gf,opacity:1,border:"none",colorScheme:"light",` +
      'backgroundColor:t.color??"#FFFFFF",color:t.fontColor??"#000000",...On(t.fontFamily),' +
      'fontSize:Math.max(6,Math.min(t.fontSize||12,.8*t.rect.size.height))*(e.scale??1),' +
      'paddingInline:2*(e.scale??1),direction:/[\\u0590-\\u08ff]/.test(m[0])?"rtl":"ltr"}' +
      ':{...Gf,opacity:0},children:l.map(',
  },
  {
    // A list is drawn twice in its fill view: EmbedPDF's own rows, and over
    // them PDFium's picture of the field, in another font — every word showed
    // doubled wherever the field has no background of its own, and an Arabic
    // row showed in one and not the other. The rows alone say it all: what is
    // there, and what is chosen.
    why: "a list field's options were drawn twice, one over the other",
    find: 'onChangeField:r}),!c&&Be(Bf,{',
    replace: 'onChangeField:r}),!1&&Be(Bf,{',
  },
  {
    // EmbedPDF writes a field's value at every key, each write several steps
    // in its engine, begun before the write of the key before had ended. On a
    // slow or busy computer the steps ran into each other and an earlier
    // write ended last: "123456" typed quickly stayed "12" (seen with the
    // processor slowed eight times, 2026-12-21). Each write from a field now
    // waits for the one before it; one that never ends is given four seconds.
    why: 'letters typed quickly into a field were lost on a slow computer',
    find: 'const d=Re(e=>{c&&c.setFormFieldValues(o,t,e)},[c,o,t]);',
    replace:
      'const d=Re(e=>{c&&(Uf.q=(Uf.q||Promise.resolve()).then(()=>new Promise(r=>{setTimeout(r,4e3);' +
      'c.setFormFieldValues(o,t,e).wait(()=>r(),()=>r())})).catch(()=>{}))},[c,o,t]);',
  },
  {
    // A triple click selects the line. EmbedPDF takes the runs of text
    // around the one clicked that share its height: the overlap had to be
    // half of the two runs' joined height, so in a line of mixed letters —
    // Arabic beside a number, a tall space beside a short letter, each a run
    // of its own in a file a browser printed — the line ended at the first
    // run of another height ("رة: INV-2026-0042" for the whole of "رقم
    // الفاتورة: INV-2026-0042", found 2026-12-21). Half of the shorter run
    // is the same line.
    why: 'a triple click selected only part of a line of mixed Arabic and Latin',
    find: 'function Fl(e,t,n,o){const i=Math.max(t,o)-Math.min(e,n),r=Math.max(0,Math.min(t,o)-Math.max(e,n));return 0!==i&&r/i>=.5}',
    replace: 'function Fl(e,t,n,o){const i=Math.min(t-e,o-n),r=Math.max(0,Math.min(t,o)-Math.max(e,n));return i>0&&r/i>=.5}',
  },
  {
    // Shift+click reaches the selection to the letter clicked. EmbedPDF has
    // no such gesture: the click cleared the selection. Its handler now asks
    // Warraq first when Shift is held on a letter, and goes on as before when
    // there is nothing to reach from (`src/embed/extendSelection.ts`). The
    // time of the last double click is forgotten with it (`a=0`): a
    // Shift+click straight after one was taken for a triple click, and
    // selected the line clicked instead.
    //
    // And a press asks Warraq which letter is meant (`onNear`, below):
    // EmbedPDF's nearest ink favoured the mark over a letter to the tall
    // letter beside the pointer, and a press on a letter whose box is only
    // its mark's found no text at all.
    why: 'Shift+click did not extend the selected text, and a press beside a letter took a mark near it',
    find: 'const u=Date.now();(0===a||u-a>=500)&&e.onClear(l);const h=e.getGeometry();if(!h)return;const m=Ml(h,t,n);-1!==m&&(o=m,i=t,r=!1,',
    replace:
      'const h=e.getGeometry();let m=h?Ml(h,t,n):-1;h&&e.onNear&&(m=e.onNear(t,m,!1));' +
      'if(s.shiftKey&&-1!==m&&e.onExtend&&e.onExtend(m,l))return a=0,void(null==(d=e.setHasTextAnchor)||d.call(e,!0));' +
      'const u=Date.now();(0===a||u-a>=500)&&e.onClear(l);if(!h)return;-1!==m&&(o=m,i=t,r=!1,',
  },
  {
    // Ctrl and the mouse wheel zoom a step a notch. EmbedPDF multiplies the
    // zoom by 1 − deltaY/100, which is made for a touchpad's pinch (a stream
    // of small moves): a mouse wheel's notch is 100, so one notch up doubled
    // the zoom, and one notch down multiplied it by nothing — the page fell
    // to its smallest size at once (found 2026-12-21). A move now counts for
    // at most 18: a fifth larger a notch, and the same back.
    why: 'Ctrl and one notch of the mouse wheel doubled the zoom, or dropped it to the smallest size',
    find: 'const t=1-.01*e.deltaY;g*=t,g=Math.max(.1,Math.min(10,g)),E(g)',
    replace: 'const t=Math.exp(-.01*Math.max(-18,Math.min(18,e.deltaY)));g*=t,g=Math.max(.1,Math.min(10,g)),E(g)',
  },
  {
    // While text is being selected, every move of the pointer asks Warraq
    // which letter it means: EmbedPDF moved the selection only while the
    // pointer was on a letter's ink or next to it, so a drag that ended past
    // the end of a line — in the margin, where a drag usually ends — left
    // the selection wherever it had last touched ink, and one that ended on
    // a line's last comma missed it.
    why: 'a drag that ended beside a line did not select to the end of the line',
    find: 'const d=Ml(c,a,n);if(e.setCursor(-1!==d?"text":null),null!==o&&i&&!r){',
    replace: 'let d=Ml(c,a,n);if(e.setCursor(-1!==d?"text":null),e.onNear&&(null!==o||e.isSelecting())&&(d=e.onNear(a,d,!0)),null!==o&&i&&!r){',
  },
  {
    why: 'Shift+click did not extend the selected text; a press and a drag did not find the letter beside the pointer',
    find: 'onLineSelect:(e,t)=>this.selectLine(n,o,e,t),setHasTextAnchor:',
    replace:
      `onLineSelect:(e,t)=>this.selectLine(n,o,e,t),onExtend:e=>"function"==typeof this.${EXTEND_METHOD}&&!0===this.${EXTEND_METHOD}(n,o,e),` +
      `onNear:(e,t,i)=>"function"==typeof this.${NEAR_METHOD}?this.${NEAR_METHOD}(n,o,e,t,i):t,setHasTextAnchor:`,
  },
];

/** Applies every patch to `code`, the viewer bundle; throws when one does not match as often as it should. */
export function patchEmbed(code: string): string {
  let out = code;
  for (const patch of EMBED_PATCHES) {
    const found = out.split(patch.find).length - 1;
    const expected = patch.count ?? 1;
    if (found !== expected) {
      throw new Error(`EmbedPDF patch (${patch.why}): expected ${expected} of ${patch.find}, found ${found}`);
    }
    out = out.split(patch.find).join(patch.replace);
  }
  return out;
}

/** The chunk of `@embedpdf/snippet` that holds its interface. */
export const isEmbedBundle = (id: string) =>
  /[\\/]@embedpdf[\\/+]snippet[@\\/][^?]*[\\/]dist[\\/]embedpdf-[A-Za-z0-9_-]+\.js$/.test(id.split('?')[0] ?? '');

const transform = (code: string, id: string) => (isEmbedBundle(id) ? { code: patchEmbed(code), map: null } : null);

/**
 * The patches, for a build and for the dev server's own modules. Add
 * `embedPatchesForDeps()` to `optimizeDeps.rolldownOptions.plugins` too: the
 * dev server pre-bundles EmbedPDF, and those bundles skip this plugin.
 */
export function embedPatches(): Plugin {
  let building = false;
  let patched = false;
  return {
    name: 'warraq:embedpdf-patches',
    enforce: 'pre',
    configResolved(config) {
      building = config.command === 'build';
    },
    transform(code, id) {
      const out = transform(code, id);
      if (out) patched = true;
      return out;
    },
    buildEnd(error) {
      // A new EmbedPDF that splits its bundle differently must not ship unpatched.
      if (building && !error && !patched) {
        this.error('EmbedPDF patches: the viewer bundle was never seen (@embedpdf/snippet dist/embedpdf-*.js)');
      }
    },
  };
}

/** The same patches for the dev server's dependency pre-bundling. */
export function embedPatchesForDeps(): { name: string; transform: typeof transform } {
  return { name: 'warraq:embedpdf-patches-deps', transform };
}
