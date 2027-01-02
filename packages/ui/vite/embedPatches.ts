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

/** Closes EmbedPDF's list on the left where it is a sheet over the page: `ui` and `doc` name what its own code has them in. */
const closeSheet = (ui: string, doc: string) =>
  `var e=warraqBox();${ui}&&e&&e.clientWidth<768&&${ui}.forDocument(${doc}).closeSidebarSlot("left","main")`;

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
  '0 (unlimited)',
  'Field name must not be empty.',
  'That field name is used by multiple fields. Choose a unique name.',
  'That field name is already used by a different widget type.',
]);

/**
 * The global Warraq's page sets to a function that stands a just-placed
 * signature picture upright on a turned page (`src/embed/turnSelected.ts`).
 */
export const UPRIGHT_GLOBAL = '__warraqEmbedUpright';

/**
 * The global Warraq's page sets to what the viewer asks about the text boxes
 * it draws (`src/embed/textTool.ts`): `hasOurTools` and `style`.
 */
export const TEXT_BOX_GLOBAL = '__warraqEmbedTextBox';

/** The global Warraq's page sets to the size of the letters in a field that leaves it to the reader (`src/embed/fieldText.ts`). */
export const FIELD_SIZE_GLOBAL = '__warraqEmbedFieldSize';

/** The global it sets to whether a field's picture is PDFium's, in a font that may lack the letters (`src/embed/fieldText.ts`). */
export const FIELD_OWN_GLOBAL = '__warraqEmbedFieldOwn';

/** The global asked before a small page at the side is drawn (`src/embed/smallPages.ts`). */
export const SMALL_PAGE_GLOBAL = '__warraqEmbedSmallPage';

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

/** …or may have: filled in here or given no picture by the file, in a font of the form's own (`t` is the field's widget). */
const OWN_FONT = `!!globalThis.${FIELD_OWN_GLOBAL}?.(t.id,t)`;

/** …and whether it is written right to left (Arabic, Hebrew), so it starts at the field's right edge. */
const RTL_TEXT = '/[\\u0590-\\u08ff]/.test(String(u.current?.value??"")+String(t?.field?.value??""))';

/**
 * In a drop-down's fill view (`m` is the chosen option's words, `a` the
 * field): whether PDFium's picture of the field shows something else — the
 * value the form stores for the option, or nothing at all for words its
 * field fonts cannot draw.
 */
const OWN_OPTION = `(!!m[0]&&(m[0]!==a.value||/[^\\u0000-\\u00ff]/.test(m[0])||${OWN_FONT}))`;

/**
 * In a drop-down's own drawing of itself (`t` is the field's widget, `e.scale`
 * the zoom): the frame and background the form gives the field, which
 * PDFium's picture drew until it was put away.
 */
const OWN_FRAME =
  'borderStyle:"solid",borderColor:t.strokeColor??"transparent",borderWidth:(t.strokeWidth??0)*(e.scale??1),' +
  'backgroundColor:t.color??"transparent"';

/**
 * In the frame around a drop-down's fill view (`t` is its widget): whether
 * the field draws itself — one that can be typed into always does, any other
 * while PDFium's picture cannot be right (`OWN_OPTION`).
 */
const DRAWS_ITSELF =
  `((e,n)=>!!(e.flag&Qt.CHOICE_EDIT)||!!n&&(n!==e.value||/[^\\u0000-\\u00ff]/.test(n)||${OWN_FONT}))` +
  '(t.field,((t.field.options||[]).find(e=>e.isSelected)||{}).label)';

export const EMBED_PATCHES: EmbedPatch[] = [
  {
    // The pages on the screen carry their comments and answers as parts laid
    // over the picture; the small pages at the side are a picture only, and it
    // was asked for without either: a filled-in form looked empty there, and a
    // page full of comments untouched (L175, 2027-01-02). Never with the forms
    // drawn by PDFium itself: that writes pictures and fonts into the file.
    // The fields have a patch of the engine of their own (`withFields`).
    why: 'the small pages at the side showed no comment, no signature and no answer of a form',
    find: 'd=this.renderCapability.forDocument(o).renderPageRect({pageIndex:e,rect:{origin:{x:0,y:0},size:a.size},options:{scaleFactor:c,dpr:t,rotation:a.rotation}});return i.set(e,d)',
    replace:
      'u=n=>this.renderCapability.forDocument(o).renderPageRect({pageIndex:e,rect:{origin:{x:0,y:0},size:a.size},options:{scaleFactor:c,dpr:t,rotation:a.rotation,withAnnotations:n,withFields:n}}),' +
      `d=globalThis.${SMALL_PAGE_GLOBAL}?.(u,o,a)??u(!0);return i.set(e,d)`,
  },
  {
    // …and is drawn again when something on its page changed (`src/embed/smallPages.ts`).
    why: 'the small pages at the side cannot be told that a page changed',
    find: 'onRefreshPages:this.refreshPages$.onGlobal}}createThumbnailScope(e){',
    replace:
      'onRefreshPages:this.refreshPages$.onGlobal,refreshPages:(e,t)=>{const n=this.taskCaches.get(e);' +
      'if(n){for(const e of t)n.delete(e);this.refreshPages$.emit(e,t)}}}}createThumbnailScope(e){',
  },
  {
    // Nothing of a file is drawn before its first zoom, and that zoom waited until the view had
    // kept one size for 150 ms: every open and every switch of tab was blank that much longer.
    // The first size is taken as it comes. A size that changes after it is still waited for; one
    // that did not is not zoomed again, which could take back a page gone to meanwhile.
    // By then the file may be closed, and asking its view for a size is an error in the window.
    why: 'a file on its way in is given its first zoom as soon as its view has a size',
    find: 'this.viewport.onViewportResize(e=>this.recalcAuto(e.documentId,ns.Top),{',
    replace:
      'this.firstSize=new Map,this.viewport.onViewportResize(e=>{const n=e.documentId;' +
      'if(!this.viewport.hasGate("zoom",n))return;this.recalcAuto(n,ns.Top);' +
      'if(this.viewport.hasGate("zoom",n))return;const o=this.viewport.forDocument(n).getMetrics();' +
      'this.firstSize.set(n,o.clientWidth+"x"+o.clientHeight)}),' +
      'this.viewport.onViewportResize(e=>{const n=e.documentId,o=this.firstSize.get(n);this.firstSize.delete(n);' +
      'if(!this.getDocumentState(n))return;' +
      'const i=o&&this.viewport.forDocument(n).getMetrics();' +
      'i&&o===i.clientWidth+"x"+i.clientHeight||this.recalcAuto(n,ns.Top)},{',
  },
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
  // The boxes of a field's properties showed the field's own words again each
  // time anything about it was drawn, and one change is still being written
  // when the next is typed: "Jeddah" typed over "Option 2" became "Option
  // 2eddah", or was lost (2026-12-31). A box now keeps what is typed in it,
  // and takes the field's own words again once the cursor is out of it: after
  // Undo it went on showing the name taken back, and wrote it again when left.
  // So does the box the cursor is in while nothing was typed in it: the answer
  // of a field just linked was put back to the old one as its box was left.
  {
    why: 'typing a field name while an earlier change is written lost letters (text field)',
    find: 'type:"text",class:Gk,value:o.name,onBlur',
    replace: 'type:"text",class:Gk,defaultValue:o.name,ref:e=>{e&&((e.getRootNode().activeElement!==e||e.value===e.shown)&&(e.value=o.name),e.shown=o.name)},onBlur',
  },
  {
    why: 'the same, the other kinds of field',
    find: 'type:"text",class:Gk,value:t.name,onBlur',
    replace: 'type:"text",class:Gk,defaultValue:t.name,ref:e=>{e&&((e.getRootNode().activeElement!==e||e.value===e.shown)&&(e.value=t.name),e.shown=t.name)},onBlur',
    count: 3,
  },
  {
    why: 'the same, the default value of a text field',
    find: 'type:"text",class:Gk,value:null!==(n=o.value)&&void 0!==n?n:"",maxLength',
    replace: 'type:"text",class:Gk,defaultValue:null!==(n=o.value)&&void 0!==n?n:"",ref:e=>{e&&((e.getRootNode().activeElement!==e||e.value===e.shown)&&(e.value=o.value??""),e.shown=o.value??"")},maxLength',
  },
  {
    why: 'the same, the choices of a list',
    find: 'type:"text",class:Gk+" flex-1",value:e.label,onBlur',
    replace: 'type:"text",class:Gk+" flex-1",defaultValue:e.label,ref:t=>{t&&((t.getRootNode().activeElement!==t||t.value===t.shown)&&(t.value=e.label),t.shown=e.label)},onBlur',
  },
  {
    // Every box of a field's properties wrote its value back when it was left,
    // changed or not, and each time was a step of Undo that did nothing
    // (2026-12-31).
    why: 'a box of a field\'s properties left as it was is not a change',
    find: 'w=Re(function(e){b({field:h(h({},g.field),e)})},[b,g.field])',
    replace:
      'w=Re(function(e){Object.keys(e).every(t=>JSON.stringify(e[t]??"")===JSON.stringify(g.field[t]??""))||b({field:h(h({},g.field),e)})},[b,g.field])',
  },
  {
    // It was the browser's own box, with OK and Cancel in the browser's
    // language, and its words in English in the Arabic app. The app asks now,
    // and links the two so that Undo can part them (`src/forms/fieldNames.ts`);
    // what is left here is to put the old name back when the answer is no.
    why: 'a field given the name of another: asked by the app, not by the browser',
    find:
      '(u(null),"conflict"===e.outcome)&&(null!==(n=null===(i=globalThis.confirm)||void 0===i?void 0:i.call(globalThis,"Share this ".concat(f,\' with the existing field "\').concat(e.fieldName,\'"?\')))&&void 0!==n&&n?s.shareField(g.id,e.targetAnnotationId,o).wait(function(){return u(null)},function(e){u(e.reason.message),t.value=g.field.name}):t.value=g.field.name)',
    replace: '(u(null),"kept"===e.outcome)&&(t.value=g.field.name)',
  },
  ...['Field name must not be empty.', 'That field name is used by multiple fields. Choose a unique name.', 'That field name is already used by a different widget type.'].map((english) => ({
    why: `why a field's new name is refused: ${english}`,
    find: `gn.reject({code:pn.Unknown,message:${JSON.stringify(english)}})`,
    replace: `gn.reject({code:pn.Unknown,message:${t(english)}})`,
  })),
  // A drawn signature is ink, placed by a handler of its own that never asked
  // how the page is turned: on a turned page it lay on its side, where a typed
  // one stood upright (the break-test of 2026-12-31). Ink needs no picture, so
  // it is turned as it is made: one Undo takes it away, and the box EmbedPDF
  // then keeps on the page is the turned one.
  {
    why: 'a drawn signature on a turned page: how the page is turned',
    find: 'const Lv={annotationType:$t.INK,create(e){const{onPreview:t,onCommit:n,getTool:o,pageSize:i,getToolContext:r}=e;',
    replace: 'const Lv={annotationType:$t.INK,create(e){const{onPreview:t,onCommit:n,getTool:o,pageSize:i,getToolContext:r}=e,warraqTurns=(e.pageRotation??0)%4;',
  },
  {
    why: 'a drawn signature on a turned page: upright under the pointer',
    find: 'const{inkList:o,strokeWidth:i}=zv(n.inkData,n.targetSize,e),a=o.flatMap(e=>e.points);',
    replace:
      'let{inkList:o,strokeWidth:i}=zv(n.inkData,n.targetSize,e);' +
      'for(let k=warraqTurns;k-->0;)o=o.map(t=>({points:t.points.map(t=>({x:e.x+t.y-e.y,y:e.y-t.x+e.x}))}));' +
      'const a=o.flatMap(e=>e.points);',
  },
  {
    why: 'a drawn signature on a turned page: upright where it is placed',
    find: 'flags:s.defaults.flags??["print"],pageIndex:e.pageIndex,id:Hn(),created:new Date};const p=m.rect;',
    replace:
      'flags:s.defaults.flags??["print"],pageIndex:e.pageIndex,id:Hn(),created:new Date};' +
      'if(warraqTurns)m={...m,...iu(m,{type:"property-update",changes:{rotation:360-90*warraqTurns}})};const p=m.rect;',
  },
  // EmbedPDF writes marks into the file in batches, one batch at a time, and
  // when a batch is done it marks everything in it written — even a mark
  // changed again while the batch was being written. That second change was
  // shown on screen and never reached the file: two quick presses of Turn
  // right saved the signature at 15° instead of 30° (found 2026-12-21, about
  // one run in three). The batch now remembers each mark as it took it, and
  // a mark changed since stays to be written by the next batch, which
  // EmbedPDF starts by itself while anything is left.
  //
  // What it remembers is the mark's whole record, not only its shape: a mark
  // deleted while the batch wrote its turn keeps its shape and changes only
  // its state, so it passed for written and the deletion never reached the
  // file. A signature turned and deleted in the same breath was still in the
  // saved file, with "Edited" gone (`e2e/save-integrity.spec.ts`, 2026-12-26).
  {
    why: 'a mark changed while it was being written: remember what the batch took',
    find: 'if(n)switch(i.committedUids.push(e),i.isEmpty=!1,r.commitState){',
    replace: 'if(n)switch(i.committedUids.push(e),(i.committedAs||(i.committedAs={}))[e]=r,i.isEmpty=!1,r.commitState){',
  },
  {
    why: 'a mark changed while it was being written: tell the state what the batch took',
    find: 'a=n.committedUids,{type:Yc,payload:{documentId:t,committedUids:a}}',
    replace: 'a=n.committedUids,{type:Yc,payload:{documentId:t,committedUids:a,committedAs:n.committedAs}}',
  },
  {
    // Marked written only when it is still what the batch wrote. A new mark
    // changed while it was being created is now in the file, so what is left
    // is an update of it, never a second copy.
    why: 'a mark changed while it was being written was marked written, and the change was lost from the saved file',
    find:
      'case Yc:{const{documentId:n,committedUids:o}=t.payload,i=e.documents[n];if(!i)return e;const r=new Set(o),a={};let s=!1;' +
      'for(const[e,t]of Object.entries(i.byUid))r.has(e)?a[e]={...t,commitState:"dirty"===t.commitState||"new"===t.commitState||"moved"===t.commitState?"synced":t.commitState}:(a[e]=t,',
    replace:
      'case Yc:{const{documentId:n,committedUids:o,committedAs:c}=t.payload,i=e.documents[n];if(!i)return e;const r=new Set(o),a={};let s=!1;' +
      'for(const[e,t]of Object.entries(i.byUid))r.has(e)&&!(c&&e in c&&c[e]!==t)?a[e]={...t,commitState:"dirty"===t.commitState||"new"===t.commitState||"moved"===t.commitState?"synced":t.commitState}:(a[e]=r.has(e)&&"new"===t.commitState&&"deleted"!==c[e].commitState?{...t,commitState:"dirty"}:t,',
  },
  {
    // Undo in the same breath as Delete: the mark was put back while its
    // deletion was being written, and went for good when that was done, from
    // the page and the file, with nothing left to undo (2026-12-31). Taken
    // off the page only when it is still the one deleted; put back, it stays
    // new, for the next batch to write (the patch above).
    why: 'a mark brought back by Undo while its deletion was being written was lost',
    find: 'case"delete":this.dispatch(md(e,o.ta.object.pageIndex,o.uid)),',
    replace:
      'case"delete":const warraqNow=this.getDocumentState(e).byUid[o.uid];' +
      '(!warraqNow||warraqNow===o.ta)&&this.dispatch(md(e,o.ta.object.pageIndex,o.uid)),',
  },
  // Where its box is narrower than 768 (a small window with the tools' panel
  // open), EmbedPDF shows a list of its own as a sheet over the lower half of
  // the page. It left it there once a signature or a stamp was chosen from it,
  // so that the press that was to put it down only closed the sheet (found
  // 2027-01-02). Beside the page, where there is room, the list stays.
  {
    why: 'in a narrow window the list of signatures goes once one is chosen: how the sheet is closed',
    find: 'l=Xo("ui").provides,c=(null!==(t=null==a?void 0:a.mode)',
    replace: `l=Xo("ui").provides,warraqBox=ma().getContainer,warraqChosen=function(){${closeSheet('l', 'n')}},c=(null!==(t=null==a?void 0:a.mode)`,
  },
  {
    why: 'the same: a signature is chosen',
    find: 'a&&a.forDocument(n).activateSignaturePlacement(e)},[a,n])',
    replace: 'a&&(a.forDocument(n).activateSignaturePlacement(e),warraqChosen())},[a,n,l])',
  },
  {
    why: 'the same: initials are chosen',
    find: 'a&&a.forDocument(n).activateInitialsPlacement(e)},[a,n])',
    replace: 'a&&(a.forDocument(n).activateInitialsPlacement(e),warraqChosen())},[a,n,l])',
  },
  {
    why: 'in a narrow window the list of stamps goes once one is chosen: how the sheet is closed',
    find: 'o=es(t).translate,i=xv().provides,r=(()=>',
    replace: `o=es(t).translate,i=xv().provides,warraqUi=Xo("ui").provides,warraqBox=ma().getContainer,warraqChosen=function(){${closeSheet('warraqUi', 't')}},r=(()=>`,
  },
  {
    why: 'the same: a stamp is chosen',
    find: 'i&&i.forDocument(t).activateStampPlacement(e,n)},[i,t])',
    replace: 'i&&(i.forDocument(t).activateStampPlacement(e,n),warraqChosen())},[i,t,warraqUi])',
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
    // It was drawn empty, and the words searched for before were put in a
    // moment later, over what had been typed meanwhile: Ctrl+F, words, Esc,
    // Ctrl+F and new words at once searched for the old ones, or for both in
    // a row, as the cursor was put in the box before they were there to be
    // chosen (row G22, 2027-01-01).
    why: 'the search box has the words searched for before in it from the moment it is drawn',
    find: 's=De(null),l=v(Se(""),2),c=l[0],d=l[1];Me(function(){},[])',
    replace: 's=De(null),l=v(Se(i?.getState().query??""),2),c=l[0],d=l[1];Me(function(){},[])',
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
      `visibility:c||${OWN_TEXT}||${OWN_FONT}?"hidden":"visible"}}),` +
      `Be("div",{style:{position:"absolute",inset:0,zIndex:1,opacity:c||${OWN_TEXT}||${OWN_FONT}?1:0,boxShadow:!c&&${OWN_TEXT}?"inset 0 0 0 1px rgba(0,0,0,.4)":"none",direction:${RTL_TEXT}?"rtl":"ltr"}`,
  },
  {
    why: 'a form field that shows its own text set it at the left where the form has it in the middle or at the right',
    find: 'color:t.fontColor,...v,fontSize:y,padding:`${f}px ${f}px`}),[',
    replace: 'color:t.fontColor,...v,fontSize:y,padding:`${f}px ${f}px`,textAlign:1===t.textAlign?"center":2===t.textAlign?"right":"start"}),[',
  },
  {
    // A field whose letters size themselves (`0 Tf`, Acrobat's own default)
    // was a box with letters of size 0: a browser takes no key in one, and
    // an Arabic answer in it could not be seen (2027-01-02).
    why: 'nothing could be typed into a form field that sets the size of its letters by itself',
    find: '{adjustedFontPx:y,wrapperStyle:b}=Hm(t.fontSize*s,!0)',
    replace: `{adjustedFontPx:y,wrapperStyle:b}=Hm((globalThis.${FIELD_SIZE_GLOBAL}?.(t,m)??(t.fontSize||12))*s,!0)`,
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
    // core (`forms.fix_appearances`). Either way the list that opens is the
    // page's paper, black on white: it took the app's dark colours from a
    // Windows set to dark, and opened black with the numbers unreadable in
    // dark blue on it (the owner's evaluation form, 2026-12-21).
    why: 'a drop-down showed the stored value of the option chosen, or nothing for an Arabic one',
    find: 'onChange:h,onBlur:i,style:{...Gf,opacity:0},children:l.map(',
    replace:
      `onChange:h,onBlur:i,style:${OWN_OPTION}?{...Gf,opacity:1,${OWN_FRAME},colorScheme:"light",` +
      'color:t.fontColor??"#000000",...On(t.fontFamily),' +
      'fontSize:Math.max(6,Math.min(t.fontSize||12,.8*t.rect.size.height))*(e.scale??1),' +
      'paddingInline:2*(e.scale??1),direction:/[\\u0590-\\u08ff]/.test(m[0])?"rtl":"ltr"}' +
      ':{...Gf,opacity:0,colorScheme:"light",backgroundColor:"#FFFFFF",color:"#000000"},children:l.map(',
  },
  {
    // A drop-down the form lets the person type into (its Edit flag) was
    // only a list to choose from: EmbedPDF shows every drop-down as one, so
    // a job or a city that was not among the options could not be entered
    // at all (found with the owner's forms, 2026-12-21). Such a field is now
    // a box to type in, with the list kept as the arrow at its end, as other
    // readers show it. The box says the option chosen, or the person's own
    // words; it is left alone while it is being typed in, and follows the
    // field the rest of the time. Words that are an option's own choose that
    // option. The engine writes words of the person's own as the field's
    // value (`ENGINE_PATCHES`, below). The box is named after the field, as
    // a text field's box is: the form's scripts check what was typed when
    // the box is left (`src/forms/FormRuntime.tsx`).
    why: 'a drop-down that the form lets the person type into could only be chosen from',
    find: 'm=l.filter(e=>e.isSelected).map(e=>e.label);return Be("select",{ref:r,',
    replace:
      'm=l.filter(e=>e.isSelected).map(e=>e.label);if(n&&s&Qt.CHOICE_EDIT){const k=m[0]??a.value??"",x=/[\\u0590-\\u08ff]/.test(k||l.map(e=>e.label).join("")),' +
      'f=e.scale??1,v=Math.min(18*f,.5*t.rect.size.width*f),' +
      `y={opacity:1,${OWN_FRAME},colorScheme:"light",color:t.fontColor??"#000000",` +
      '...On(t.fontFamily),fontSize:Math.max(6,Math.min(t.fontSize||12,.8*t.rect.size.height))*f,direction:x?"rtl":"ltr"};' +
      'return Be(B,{children:[Be("input",{ref:e=>{null==r||r(e),e&&e.getRootNode().activeElement!==e&&e.value!==k&&(e.value=k)},' +
      'type:"text",title:"",required:u,disabled:d,name:a.name,"aria-label":c,autoComplete:"off",' +
      'onInput:e=>{const t=e.target.value;null==o||o({...a,value:t,options:l.map(e=>({...e,isSelected:e.label===t}))})},' +
      'onBlur:i,style:{...Gf,...y,cursor:"text",width:"calc(100% - "+v+"px)",left:x?v:0,paddingInline:2*f,borderInlineEndWidth:0}}),' +
      'Be("select",{disabled:d,"aria-label":c,tabIndex:-1,value:m[0]||"",onChange:h,onBlur:i,' +
      'style:{...Gf,...y,width:v,left:x?0:"auto",right:x?"auto":0,borderInlineStartWidth:0},' +
      'children:l.map((e,t)=>Be("option",{value:e.label,children:e.label},t))})]})}' +
      'return Be("select",{ref:r,',
  },
  {
    // The words a drop-down shows itself were drawn over PDFium's picture
    // of the field, which went on showing through: "Finance" over the FIN
    // stored for it read as both at once, and an Arabic option had the
    // letter stored for it beside it and the picture's arrow across it
    // (seen in a picture of the page, 2026-12-21; the test before it asked
    // only whether the list could be seen). While a drop-down draws itself
    // the picture is put away, as a text field's is while it is typed in.
    why: "a drop-down's own words were drawn over PDFium's picture of the value stored for them",
    find: 'Be(Bf,{pageIndex:o,annotation:t,scaleFactor:n,renderKey:a,style:{pointerEvents:"none"}}),Be(nv,{',
    replace:
      `Be(Bf,{pageIndex:o,annotation:t,scaleFactor:n,renderKey:a,style:{pointerEvents:"none",visibility:${DRAWS_ITSELF}?"hidden":"visible"}}),Be(nv,{`,
  },
  {
    // A drop-down that can be typed into has two parts, the box and the
    // list's arrow. EmbedPDF asks the page which element has the keyboard,
    // and inside its own shadow tree the page always answers with the
    // viewer itself: a field with one part never noticed, but here a press
    // on the arrow was taken from it and given to the box (the list shut as
    // it opened), and going from one part to the other let go of the field.
    // It asks its own tree instead. (And, as every kind of field does below,
    // whether it is still the chosen field at that moment.)
    why: "a press on the arrow of a drop-down that can be typed into was taken from it: the list shut as it opened",
    find: 'u&&c.current&&!c.current.contains(document.activeElement)&&(d.current??c.current).focus()',
    replace:
      'u&&(!i||i.getSelectedFieldId()===t.id)&&c.current&&!c.current.contains(c.current.getRootNode().activeElement??document.activeElement)&&(d.current??c.current).focus()',
  },
  {
    why: 'going from the box of a drop-down that can be typed into to its arrow let go of the field',
    find: '(null==(e=c.current)?void 0:e.contains(document.activeElement))||(null==i?void 0:i.getSelectedFieldId())===t.id&&(null==i||i.deselectField())',
    replace:
      '(null==(e=c.current)?void 0:e.contains(e.getRootNode().activeElement??document.activeElement))||(null==i?void 0:i.getSelectedFieldId())===t.id&&(null==i||i.deselectField())',
  },
  {
    // A field takes the cursor a moment after it becomes the chosen one,
    // once the screen has drawn. EmbedPDF gave it the cursor then even when
    // the person had gone on by that moment, and the cursor came back to the
    // field just left: of two Tabs pressed quickly the second did nothing,
    // and so did a Tab that followed quick typing ("text fields keep to
    // their length" in form-fill.spec.ts failed one run in three on a busy
    // computer, 2026-12-21; with the screen's frames held back, every
    // second Tab was lost). Each kind of field now asks, at that moment,
    // whether it is still the chosen one: a box here, then a tick box and a
    // radio button, then a list; a drop-down two patches above. (0.4.45
    // shipped the same four patches under "Tab out of …"; these are those.)
    why: 'a box left before the screen had drawn took the cursor back: a second Tab pressed quickly did nothing',
    find: 'Me(()=>{h&&u.current&&document.activeElement!==u.current&&u.current.focus()},[h])',
    replace:
      'Me(()=>{h&&(!i||i.getSelectedFieldId()===t.id)&&u.current&&document.activeElement!==u.current&&u.current.focus()},[h])',
  },
  {
    why: 'a tick box or a radio button left before the screen had drawn took the cursor back',
    find: 'Me(()=>{u&&d.current&&document.activeElement!==d.current&&d.current.focus()},[u])',
    replace:
      'Me(()=>{u&&(!r||r.getSelectedFieldId()===t.id)&&d.current&&document.activeElement!==d.current&&d.current.focus()},[u])',
    count: 2,
  },
  {
    why: 'a list left before the screen had drawn took the cursor back',
    find: 'Me(()=>{h&&u.current&&!u.current.contains(document.activeElement)&&u.current.focus()},[h])',
    replace:
      'Me(()=>{h&&(!i||i.getSelectedFieldId()===t.id)&&u.current&&!u.current.contains(document.activeElement)&&u.current.focus()},[h])',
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
    // A click on a row of a several-choice list wrote "the rows as last
    // drawn, and this one": a second row clicked before the first write was
    // drawn left the first out, on the page and in the file. While a list's
    // own writes are on their way (`Uf.q`, the next patch), and
    // until the last of them is drawn, a click goes on from what the click
    // before it asked for (`P`: `f` the rows as drawn then, `t` as asked
    // for, `over` the write done). A moment after that write is over it is
    // forgotten: from then on what is drawn is right, whatever it is (a
    // choice refused, an Undo).
    why: 'two rows of a several-choice list clicked quickly: the first was lost',
    find:
      'v=Re(e=>{if(d)return;const t=c.map((t,n)=>({...t,isSelected:u?n===e?!t.isSelected:t.isSelected:n===e}));null==o||o({...s,options:t})},[d,u,c,s,o]);return Be("div",{ref:r,onBlur:i,style:f,',
    replace:
      'P=De(null),v=Re(e=>{if(d)return;const g=P.current,b=g&&(!g.over||g.f===c)?g.t:c,' +
      't=b.map((t,n)=>({...t,isSelected:u?n===e?!t.isSelected:t.isSelected:n===e}));null==o||o({...s,options:t});' +
      'const k=P.current={f:c,t,over:!1};Promise.resolve(Uf.q).then(()=>{k.over=!0;setTimeout(()=>{P.current===k&&(P.current=null)},100)})' +
      '},[d,u,c,s,o]);return Be("div",{ref:r,onBlur:i,style:f,',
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
  // A text box typed on a page (Fill & sign › Type on the page, Comment ›
  // Text box) has Warraq's own frame and tools beside it, the same as a text
  // in Edit (`src/embed/EmbedTextLayer.tsx`). The viewer's frame of hair's width,
  // its eight dots, its round handle and its menu stay away from that one;
  // in the container below, `$own` says so. `b||w`: it is locked, and keeps
  // the viewer's.
  {
    why: "a text box with Warraq's own tools has none of the viewer's handles",
    find: 'J=De(null),ee=Q&&u&&!d,te=Q&&h&&!d,ne=Q&&m&&!d,',
    replace:
      `J=De(null),$own=Q&&!!globalThis.${TEXT_BOX_GLOBAL}?.hasOurTools(a.object,b||w),` +
      'ee=Q&&u&&!d,te=Q&&h&&!d&&!$own,ne=Q&&m&&!d&&!$own,',
  },
  {
    why: "a text box with Warraq's own tools has no second frame",
    find: 'const Ve=l&&!d,Xe=',
    replace: 'const Ve=l&&!d&&!$own,Xe=',
  },
  {
    why: "a text box with Warraq's own tools has no second menu",
    find: 'y&&!d&&!Ne&&Be(Wl,{',
    replace: 'y&&!d&&!$own&&!Ne&&Be(Wl,{',
  },
  {
    // A press on a text is found by this, and its words are put away while
    // they are typed again (`src/embed/textView.ts`).
    why: 'which mark is which on the page',
    find: 'return Be("div",{"data-no-interaction":!0,children:[Be("div",{style:{...ct,',
    replace:
      'return Be("div",{"data-no-interaction":!0,"data-annotation":a.object.id,"data-annotation-type":a.object.type,' +
      'children:[Be("div",{style:{...ct,',
  },
  {
    // The viewer set them near enough: Arabic stood 4 points above where the
    // saved file has it, in another face, and a new line was a space.
    why: 'the words of a text box stand where the file will have them, in the same face',
    find: 'cursor:n?"text":a?"pointer":"default",outline:"none",...m},contentEditable:n,...Lm,children:o.object.contents})})}function rp(',
    replace:
      'cursor:n?"text":a?"pointer":"default",outline:"none",...m,' +
      `...!n&&globalThis.${TEXT_BOX_GLOBAL}?.style(o.object,r)` +
      '},contentEditable:n,...Lm,children:o.object.contents})})}function rp(',
  },
  // Resting the pointer on an empty field that must be filled showed "Please
  // fill out this field." in the browser's language, whatever the app's
  // (2026-12-31). A title that is there and empty keeps the browser quiet.
  ...(
    [
      ['a field of one box a letter', 'Be("input",{ref:t,required:n,'],
      ['a field of several lines', 'Be("textarea",{ref:a,required:k,'],
      ['a text field', 'Be("input",{ref:a,required:k,'],
      ['a drop-down or list', 'Be("select",{ref:r,required:u,'],
    ] as const
  ).map(([field, find]) => ({
    why: `the browser puts no words of its own over ${field}`,
    find,
    replace: find.replace('required:', 'title:"",required:'),
  })),
  {
    why: 'the browser puts no words of its own over a box for a number',
    find: 'j("input",{type:"number",',
    replace: 'j("input",{title:"",type:"number",',
    count: 3,
  },
  {
    why: 'the box for the most characters a field takes spoke English, and so did the browser over it',
    find: 'Be("input",{type:"number",min:"0",class:Gk,value:c||"",placeholder:"0 (unlimited)",',
    replace: `Be("input",{type:"number",title:"",min:"0",class:Gk,value:c||"",placeholder:${t('0 (unlimited)')},`,
  },
  // What is changed about one box of a field is changed about its others too
  // (the buttons of a question, fields linked by name). EmbedPDF made that a
  // step of its own in Undo's list, after the person's: Undo took back the
  // one nobody had made, wrote a new step in doing so, and the button that was
  // moved stayed where it was (2026-12-31).
  {
    why: 'what follows for the other boxes of a field is no step of its own in Undo',
    find: 'patch:{field:{...o}}});this.annotation.forDocument(e).updateAnnotations(r)}',
    replace: 'patch:{field:{...o}}});r.follows=!0,this.annotation.forDocument(e).updateAnnotations(r)}',
  },
  {
    why: 'the same, where a change to several marks is made',
    find: 'if(!this.history)return r(),void(!1!==this.config.autoCommit&&this.commit(n));const a=i.map(({pageIndex:e,id:t,patch:n,originalObject:o})=>({pageIndex:e,id:t,originalPatch',
    replace: 'if(!this.history||e.follows)return r(),void(!1!==this.config.autoCommit&&this.commit(n));const a=i.map(({pageIndex:e,id:t,patch:n,originalObject:o})=>({pageIndex:e,id:t,originalPatch',
    count: 2,
  },
  {
    // A change of a mark can bring others with it: a thicker line has a larger
    // box, and so have larger letters. Its Undo put back only what was asked
    // for, and left the box as it had become.
    why: 'Undo of a change to a mark puts back all that it changed',
    find: 'const l=Object.fromEntries(Object.keys(n).map(e=>[e,r[e]])),c={execute:s,undo:()=>{this.dispatch(dd(i,e,t,l))',
    replace: 'const l=Object.fromEntries(Object.keys(a).map(e=>[e,r[e]])),c={execute:s,undo:()=>{this.dispatch(dd(i,e,t,l))',
  },
  // EmbedPDF's windows and menus lost an Escape in two ways, and the Print
  // window stayed open (GitHub's full runs of 2027-01-01). They began to listen
  // only after they had been drawn (`Me`, useEffect, which waits for the next
  // picture), up to 50 ms on a busy computer: `Pe` is useLayoutEffect, from the
  // moment they are there. And each time they were drawn again they stopped
  // listening and began anew: when that came of the key itself, by the menu
  // that was still closing and heard it first, they were not told of it. They
  // listen once now, for as long as they are there, and what is to be called
  // is kept beside their own element (`c` and `a` are their refs). The sheet a
  // phone has for a menu is drawn only after it listens, and needs nothing.
  {
    why: 'Escape closes one of its windows from the moment it is on the screen, whatever is drawn again meanwhile',
    find: 'Me(function(){if(t){var e=function(e){"Escape"===e.key&&(null==i||i())};return document.addEventListener("keydown",e),function(){return document.removeEventListener("keydown",e)}}},[t,i])',
    replace: 'Pe(function(){c.close=i}),Pe(function(){if(t){var e=function(e){"Escape"===e.key&&(null==c.close||c.close())};return document.addEventListener("keydown",e),function(){return document.removeEventListener("keydown",e)}}},[t])',
  },
  {
    why: 'the same for its menus',
    find: 'Me(function(){var e=function(e){"Escape"===e.key&&i()};return document.addEventListener("keydown",e),function(){return document.removeEventListener("keydown",e)}},[i])',
    replace: 'Pe(function(){a.close=i}),Pe(function(){var e=function(e){"Escape"===e.key&&a.close()};return document.addEventListener("keydown",e),function(){return document.removeEventListener("keydown",e)}},[])',
  },
];

/** `name`, an expression of the engine's own code, with the mark that says UTF-8 when it is more than ASCII. */
const utf8Named = (name: string) =>
  `(Array.from(${name}).some((c) => c.codePointAt(0) > 127) ? String.fromCharCode(65279) + ${name}.trim() : ${name})`;

/**
 * The same for EmbedPDF's engine, the code that drives PDFium. It runs in a
 * worker (`worker: true` in `src/embed/EmbedViewer.tsx`, for every host)
 * that EmbedPDF starts from its own source, kept as one long string in a
 * chunk of its own: what is found and replaced here is that string as it is
 * written there, so a line's end is the two characters `\n`, and nothing
 * put in may hold a quote mark `'` or a line's end of its own.
 */
export const ENGINE_PATCHES: EmbedPatch[] = [
  {
    // Asked for a page with its marks, PDFium leaves the fields out. Here the
    // pictures the file holds of them are drawn in, and none is made up; not
    // those of hidden fields (2), nor of those not for the screen (32).
    why: 'the small pages at the side showed no field of a form',
    find: '      );\\n      if (shouldRenderForms) {\\n',
    replace:
      '      );\\n      const fields = options != null && options.withFields ? this.pdfiumModule.FPDFPage_GetAnnotCount(pageCtx.pagePtr) : 0;\\n' +
      '      for (let i = 0; i < fields; i++) pageCtx.withAnnotation(i, (field) => { ' +
      'if (!field || this.pdfiumModule.FPDFAnnot_GetSubtype(field) !== PdfAnnotationSubtype.WIDGET || this.pdfiumModule.FPDFAnnot_GetFlags(field) & 34) return; ' +
      'if (this.pdfiumModule.EPDFAnnot_HasAppearanceStream(field, 0)) this.pdfiumModule.EPDF_RenderAnnotBitmap(bitmapPtr, pageCtx.pagePtr, field, 0, mPtr, 16); });\\n' +
      '      if (shouldRenderForms) {\\n',
  },
  {
    // A field that shows its own text (Arabic, or letters its font lacks) has
    // its picture put away, and its frame with it: the frame has no width of
    // its own where the form leaves it to the reader, and then it is 1 (ISO
    // 32000-2, table 168). And its words stood at the left where the form
    // sets them in the middle or at the right (`/Q`), 2027-01-02.
    // Whether the file holds a picture of it is asked here too, before PDFium
    // makes one up (`smallPageWords.ts`, `fieldText.ts`): of every other mark
    // the viewer knows it already.
    why: 'a form field that shows its own text lost its frame, and the side its text is set from',
    find:
      'const { width: strokeWidth } = this.getBorderStyle(annotationPtr);\\n    return {\\n      pageIndex: page.index,\\n' +
      '      id: index,\\n      type: PdfAnnotationSubtype.WIDGET,\\n',
    replace:
      'const border = this.getBorderStyle(annotationPtr);\\n    const strokeWidth = border.ok || !strokeColor ? border.width : 1;\\n' +
      '    const side = this.memoryManager.malloc(4);\\n' +
      '    const textAlign = this.pdfiumModule.FPDFAnnot_GetNumberValue(annotationPtr, "Q", side) ? this.pdfiumModule.pdfium.getValue(side, "float") : 0;\\n' +
      '    this.memoryManager.free(side);\\n    const appearanceModes = this.pdfiumModule.EPDFAnnot_GetAvailableAppearanceModes(annotationPtr);\\n' +
      '    return {\\n      appearanceModes,\\n      textAlign,\\n      pageIndex: page.index,\\n' +
      '      id: index,\\n      type: PdfAnnotationSubtype.WIDGET,\\n',
  },
  // A form can ask for its answers to be drawn anew (`/NeedAppearances true`,
  // as every form of LibreOffice does). PDFium does so each time it takes up a
  // page, twice for each letter typed, and an Arabic answer takes it 8 ms, for
  // it makes its font again: with 80 on the page the box showed what was typed
  // after 8 seconds, and Save waited too (2027-01-02, row L220). Here each page's
  // answers are drawn once, when it is first taken up, and PDFium is not
  // asked again: the wish has another name of the same length in the view's own
  // copy of the file, and its own name again in what the view saves. A wish that
  // stands in a packed part of the file (`/ObjStm`) is seen once PDFium has
  // written the file out.
  {
    why: 'the answers of a form that asks for it are drawn anew once, not at every letter',
    find:
      'const filePtr = this.memoryManager.malloc(length);\\n    this.pdfiumModule.pdfium.HEAPU8.set(array, filePtr);\\n' +
      '    const docPtr = this.pdfiumModule.FPDF_LoadMemDocument(filePtr, length, (options == null ? void 0 : options.password) ?? "");\\n',
    replace: 'const { filePtr, docPtr, asks } = openForView(this, array, options?.password ?? "");\\n',
  },
  {
    why: 'which pages had their answers drawn anew is kept with the file',
    find: 'this.cache.setDocument(file.id, filePtr, docPtr, normalizeRotation);\\n',
    replace: 'this.cache.setDocument(file.id, filePtr, docPtr, normalizeRotation), asks && (this.cache.getContext(file.id).pageCache.drawnAnew = new Set());\\n',
  },
  {
    why: 'the answers of a page are drawn anew when it is first taken up',
    find: 'this.cache.set(pageIdx, ctx);\\n',
    replace: 'this.cache.set(pageIdx, ctx), this.drawnAnew && !this.drawnAnew.has(pageIdx) && (this.drawnAnew.add(pageIdx), drawAnswers(ctx));\\n',
  },
  {
    why: 'the wish to have the answers drawn anew stays in the file',
    find: 'this.pdfiumModule.PDFiumExt_CloseFileWriter(writerPtr);\\n    return buffer;',
    replace: 'this.pdfiumModule.PDFiumExt_CloseFileWriter(writerPtr);\\n    renameWish(new Uint8Array(buffer), "/ZoodAppearances", "/NeedAppearances");\\n    return buffer;',
  },
  {
    why: 'how the answers of a form are drawn anew once',
    find: 'const DEFAULT_CONFIG = {\\n  pageTtl',
    replace:
      'function placesOf(bytes, name) { const found = []; const code = [...name].map((c) => c.charCodeAt(0)); ' +
      'for (let at = bytes.indexOf(code[0]); at !== -1; at = bytes.indexOf(code[0], at + 1)) ' +
      'if (code.every((c, k) => bytes[at + k] === c)) found.push(at); return found; }\\n' +
      'function renameWish(bytes, was, now) { ' +
      'const wished = placesOf(bytes, was).filter((at) => { let k = at + was.length; while (k < at + was.length + 16 && bytes[k] <= 32) k += 1; ' +
      'return String.fromCharCode(...bytes.subarray(k, k + 4)) === "true"; }); ' +
      'for (const at of wished) for (let k = 0; k < now.length; k += 1) bytes[at + k] = now.charCodeAt(k); return wished.length > 0; }\\n' +
      'function openForView(engine, array, password) { const pdf = engine.pdfiumModule; ' +
      'const open = (bytes) => { const filePtr = engine.memoryManager.malloc(bytes.length); pdf.pdfium.HEAPU8.set(bytes, filePtr); ' +
      'const own = pdf.pdfium.HEAPU8.subarray(filePtr, filePtr + bytes.length); ' +
      'const asks = renameWish(own, "/NeedAppearances", "/ZoodAppearances"); ' +
      'return { filePtr, docPtr: pdf.FPDF_LoadMemDocument(filePtr, bytes.length, password), asks }; }; ' +
      'const given = open(array); ' +
      'if (!given.docPtr || given.asks || array.length > 64 * 1024 * 1024 || pdf.FPDF_GetFormType(given.docPtr) === 0 || placesOf(array, "/ObjStm").length === 0) return given; ' +
      'const plain = new Uint8Array(engine.saveDocument(given.docPtr)); if (!renameWish(plain, "/NeedAppearances", "/ZoodAppearances")) return given; ' +
      'renameWish(plain, "/ZoodAppearances", "/NeedAppearances"); const again = open(plain); ' +
      'const [use, leave] = again.docPtr ? [again, given] : [given, again]; ' +
      'if (leave.docPtr) pdf.FPDF_CloseDocument(leave.docPtr); engine.memoryManager.free(leave.filePtr); return use; }\\n' +
      // An answer that has its picture keeps it, as before, but for one: words
      // PDFium can draw that are not in it, as a program leaves them that only
      // writes the answers (it was the old answer that was seen). Not one a script
      // may have dressed (`/AA`), nor a password, nor anything in a signed file.
      'function isOutOfDate(pdf, box, text) { const answer = text("V") ?? ""; ' +
      'if (!answer || pdf.FPDFAnnot_HasKey(box, "AA") || pdf.FPDFAnnot_HasKey(box, "Parent") || [...answer].some((c) => c.charCodeAt(0) > 255)) return false; ' +
      'const drawn = readString(pdf.pdfium, (at, size) => pdf.FPDFAnnot_GetAP(box, 0, at, size), pdf.pdfium.UTF16ToString) ?? ""; ' +
      'const letters = (words) => [...words].filter((c) => c.toLowerCase() !== c.toUpperCase() || (c >= "0" && c <= "9")).join(""); ' +
      'const shown = [...drawn.matchAll(/[(]((?:[^()]|[(][^()]*[)])*)[)]/g)].map((m) => m[1]).join(""); ' +
      'return !shown.includes("*") && !letters(shown).includes(letters(answer)); }\\n' +
      'function drawAnswers(pageCtx) { const pdf = pageCtx.pdf; const unsure = []; const signed = pdf.FPDF_GetSignatureCount(pageCtx.docPtr) > 0; ' +
      'for (let k = 0; k < pdf.FPDFPage_GetAnnotCount(pageCtx.pagePtr); k += 1) pageCtx.withAnnotation(k, (box) => { ' +
      'if (pdf.FPDFAnnot_GetSubtype(box) !== PdfAnnotationSubtype.WIDGET) return; ' +
      'const text = (key) => readString(pdf.pdfium, (at, size) => pdf.FPDFAnnot_GetStringValue(box, key, at, size), pdf.pdfium.UTF16ToString); ' +
      'const kind = text("FT"); const bare = !pdf.FPDFAnnot_HasKey(box, "AP"); ' +
      'if (bare && !kind) unsure.push(k); ' +
      'else if (bare ? kind === "Tx" || kind === "Ch" : kind === "Tx" && !signed && isOutOfDate(pdf, box, text)) pdf.EPDFAnnot_GenerateFormFieldAP(box); }); ' +
      'const answers = [PDF_FORM_FIELD_TYPE.TEXTFIELD, PDF_FORM_FIELD_TYPE.COMBOBOX, PDF_FORM_FIELD_TYPE.LISTBOX]; ' +
      'if (unsure.length > 0) pageCtx.withFormHandle((form) => { for (const k of unsure) pageCtx.withAnnotation(k, (box) => { ' +
      'if (answers.includes(pdf.FPDFAnnot_GetFormFieldType(form, box))) pdf.EPDFAnnot_GenerateFormFieldAP(box); }); }); }\\n' +
      'const DEFAULT_CONFIG = {\\n pageTtl',
  },
  // The name of a form field. This PDFium writes it as bare UTF-8, which every
  // reader takes for Latin letters: an Arabic name was garbled in the file,
  // and garbled once more each time the field was written again (2026-12-31).
  // With the mark U+FEFF before it, the bytes say that they are UTF-8 (PDF
  // 2.0); saving then writes the name the way older readers know too
  // (`rebase.rs`). The three places are: made, renamed, changed.
  {
    why: 'an Arabic name given to a new form field was saved garbled',
    find: 'const fieldName = ((_a = widget.field) == null ? void 0 : _a.name) ?? "";',
    replace: `const fieldName = ${utf8Named('(widget.field?.name ?? "")')};`,
  },
  {
    // …and marked: the core joins boxes of one name into one field when the
    // file leaves the view, and only those named here (`settle.rs`).
    why: 'an Arabic name was garbled when a form field was renamed',
    find:
      'const ok = this.withWString(\\n            name,\\n' +
      '            (namePtr) => this.pdfiumModule.EPDFAnnot_SetFormFieldName(formHandle, annotationPtr, namePtr)\\n          );\\n',
    replace:
      'const ok = nameAside(this, annotationPtr, name) || nameField(this, formHandle, annotationPtr, name);\\n' +
      '          if (!fieldIsAside(this, annotationPtr)) markBox(this, annotationPtr, "one");\\n',
  },
  {
    why: 'an Arabic name was garbled when anything else about its form field changed',
    find:
      'if (annotation.field.name) {\\n      this.withWString(\\n        annotation.field.name,\\n' +
      '        (namePtr) => this.pdfiumModule.EPDFAnnot_SetFormFieldName(formHandle, annotationPtr, namePtr)\\n      );\\n    }\\n',
    replace: 'if (annotation.field.name) nameField(this, formHandle, annotationPtr, annotation.field.name);\\n',
    count: 3,
  },
  {
    // Words of the person's own in a drop-down that takes them. The engine
    // sets a drop-down by the number of the option chosen and did nothing
    // when none was: such words were never written, and Undo could not
    // bring them back. They are typed into PDFium's own field, the way it
    // takes them from a keyboard: all its text replaced by the words and a
    // space, then the Backspace key (8) to take the space back. The key is
    // what matters: PDFium keeps the option that was chosen before until a
    // key is pressed, and would throw the words away (seen 2026-12-21:
    // "Analyst" chosen, then emptied, stayed "Analyst"). A key that types
    // nothing will not do: PDFium wrote it after the words as a stray
    // character. 262144 is the Edit flag of a choice field (ISO 32000-1,
    // table 230). One that takes no words is given its answer straight: Undo
    // of the first choice in it did nothing (2026-12-31).
    why: "words typed into a drop-down that takes the person's own were never written to the form",
    find:
      'const selectedIndex = field.options.findIndex((opt) => opt.isSelected);\\n' +
      '              if (selectedIndex >= 0) {\\n' +
      '                if (!this.pdfiumModule.FORM_SetIndexSelected(',
    replace:
      'const selectedIndex = field.options.findIndex((opt) => opt.isSelected);\\n' +
      '              if (selectedIndex < 0 && (field.flag & 262144) !== 0 && typeof field.value === "string" && ' +
      'this.pdfiumModule.FORM_SelectAllText(formHandle, pageCtx.pagePtr)) { ' +
      'const typed = field.value + " "; const typedLength = 2 * (typed.length + 1); ' +
      'const typedPtr = this.memoryManager.malloc(typedLength); ' +
      'this.pdfiumModule.pdfium.stringToUTF16(typed, typedPtr, typedLength); ' +
      'this.pdfiumModule.FORM_ReplaceSelection(formHandle, pageCtx.pagePtr, typedPtr); this.memoryManager.free(typedPtr); ' +
      'this.pdfiumModule.FORM_OnChar(formHandle, pageCtx.pagePtr, 8, 0); }\\n' +
      '              if (selectedIndex < 0 && (field.flag & 262144) === 0) { this.pdfiumModule.FORM_ForceToKillFocus(formHandle); ' +
      'this.withWString(field.value ?? "", (at) => this.pdfiumModule.EPDFAnnot_SetFormFieldValue(formHandle, annotationPtr, at)); ' +
      'return PdfTaskHelper.resolve(true); }\\n' +
      '              if (selectedIndex >= 0) {\\n' +
      '                if (!this.pdfiumModule.FORM_SetIndexSelected(',
  },
  // Deleting a field took its box off the page and nothing else: PDFium cannot
  // take a field out of a form. Its name, answer and calculation stayed in the
  // saved file, unseen, and Undo drew a new field over the old one, without
  // its tick, its stored values or its calculation (2026-12-31). A field is
  // set aside instead: hidden, under a name nobody uses, and marked with what
  // it was, so that Undo gives back the very same field. What is still set
  // aside when the file leaves the view is taken out of it by the core
  // (`warraq-pdf/src/forms/settle.rs`, which reads these marks).
  {
    why: 'a deleted form field is set aside whole, for Undo',
    find: 'result = this.removeAnnotationByName(pageCtx.pagePtr, annotation.id);\\n    if (!result) {',
    replace: 'result = setFieldAside(this, pageCtx, annotation.id) || this.removeAnnotationByName(pageCtx.pagePtr, annotation.id);\\n    if (!result) {',
  },
  {
    why: 'a deleted form field given back by Undo is the one that was deleted',
    find: 'let widgetFormHandle;\\n    if (annotation.type === PdfAnnotationSubtype.WIDGET) {',
    replace:
      'let widgetFormHandle;\\n    if (annotation.type === PdfAnnotationSubtype.WIDGET && annotation.id && giveFieldBack(this, pageCtx, annotation.id)) { pageCtx.release(); return PdfTaskHelper.resolve(annotation.id); }\\n' +
      '    if (annotation.type === PdfAnnotationSubtype.WIDGET) {',
  },
  {
    // Each on one line: a line put into the worker is a whole statement.
    // A name is written where it stands: on the box, or on the field the box
    // is part of. The view knows a field below another by the names of both
    // (`person.first`), and PDFium wrote that whole name as the field's own,
    // so anything changed about it made it `person.person.first`.
    // With other boxes under its name a box set aside keeps it: they need it.
    // One renamed while it is aside (Undo pressed twice in one breath: the
    // name, then the field) has the name it is given back with changed, or,
    // where others share it, its own name as if it were there.
    // A mark begins with letters of this run of the view's own: one like it
    // that came with the file is not ours. Such a field was not shown, and
    // was gone at the next save (2026-12-31).
    why: 'how a form field is set aside and given back',
    find: 'MEMORY: MEMORY_LIMITS\\n};\\nconst ',
    replace:
      'MEMORY: MEMORY_LIMITS\\n};\\n' +
      'function markOf(engine, box) { const mark = engine.getAnnotString(box, "ZoodField") ?? ""; ' +
      'return engine.zoodSession && mark.startsWith(engine.zoodSession) ? mark.slice(engine.zoodSession.length) : ""; }\\n' +
      'function setMark(engine, box, mark) { engine.zoodSession ??= Math.random().toString(36).slice(2, 10) + ":"; ' +
      'engine.setAnnotString(box, "ZoodField", engine.zoodSession + mark); }\\n' +
      'function fieldIsAside(engine, box) { return markOf(engine, box).startsWith("away "); }\\n' +
      'function markBox(engine, box, mark) { const was = markOf(engine, box); ' +
      'if (!was || mark === "one") setMark(engine, box, was.endsWith("-") ? mark + "-" : mark); }\\n' +
      'function nameAside(engine, box, name) { if (!fieldIsAside(engine, box)) return false; ' +
      'const [, flags, ...was] = markOf(engine, box).split(" "); ' +
      'if (!was.join(" ")) return false; setMark(engine, box, "away " + flags + " " + name); return true; }\\n' +
      'function fullName(engine, form, box) { const pdf = engine.pdfiumModule; ' +
      'return readString(pdf.pdfium, (buffer, length) => pdf.FPDFAnnot_GetFormFieldName(form, box, buffer, length), pdf.pdfium.UTF16ToString) ?? ""; }\\n' +
      'function nameField(engine, form, box, name) { const pdf = engine.pdfiumModule; ' +
      'const was = fullName(engine, form, box); if (was === name) return true; ' +
      'if (pdf.FPDFAnnot_HasKey(box, "T")) { const own = engine.getAnnotString(box, "T") ?? ""; ' +
      'const above = own && was.endsWith("." + own) ? was.slice(0, -own.length) : ""; ' +
      'return engine.setAnnotString(box, "T", name.startsWith(above) ? name.slice(above.length) : name); } ' +
      `const put = (part) => engine.withWString(${utf8Named('part')}, (at) => pdf.EPDFAnnot_SetFormFieldName(form, box, at)); ` +
      'if (!put(name)) return false; ' +
      'const now = fullName(engine, form, box); const above = now !== name && now.endsWith("." + name) ? now.slice(0, -name.length) : ""; ' +
      'return above && name.startsWith(above) ? put(name.slice(above.length)) : true; }\\n' +
      'function setFieldAside(engine, pageCtx, id) { const pdf = engine.pdfiumModule; ' +
      'const box = engine.getAnnotationByName(pageCtx.pagePtr, id); if (!box) return false; ' +
      'try { if (pdf.FPDFAnnot_GetSubtype(box) !== PdfAnnotationSubtype.WIDGET) return false; ' +
      'if (fieldIsAside(engine, box)) return true; ' +
      'const flags = pdf.FPDFAnnot_HasKey(box, "F") ? pdf.FPDFAnnot_GetFlags(box) : -1; ' +
      'const name = pageCtx.withFormHandle((form) => { if (pdf.FPDFAnnot_GetFormControlCount(form, box) !== 1) return ""; ' +
      'const full = fullName(engine, form, box); nameField(engine, form, box, full.slice(0, full.lastIndexOf(".") + 1) + "zood-away-" + id); return full; }); ' +
      'setMark(engine, box, "away " + flags + " " + name); ' +
      'return !!pdf.FPDFAnnot_SetFlags(box, Math.max(0, flags) | 2); ' +
      '} finally { pdf.FPDFPage_CloseAnnot(box); } }\\n' +
      'function giveFieldBack(engine, pageCtx, id) { const pdf = engine.pdfiumModule; ' +
      'const box = engine.getAnnotationByName(pageCtx.pagePtr, id); if (!box) return false; ' +
      'try { if (!fieldIsAside(engine, box)) return false; ' +
      'const [, flags, ...words] = markOf(engine, box).split(" "); const name = words.join(" "); ' +
      'if (name) pageCtx.withFormHandle((form) => nameField(engine, form, box, name)); ' +
      'pdf.FPDFAnnot_SetFlags(box, Math.max(0, Number(flags))); ' +
      'setMark(engine, box, Number(flags) < 0 ? "back-" : "back"); return true; ' +
      '} finally { pdf.FPDFPage_CloseAnnot(box); } }\\n' +
      'const ',
  },
  {
    why: 'a form field that is set aside is not on the page',
    find: '  readPdfWidgetAnno(doc, page, annotationPtr, formHandle, index) {\\n    const pageRect',
    replace: '  readPdfWidgetAnno(doc, page, annotationPtr, formHandle, index) {\\n    if (fieldIsAside(this, annotationPtr)) return;\\n    const pageRect',
  },
  {
    why: 'a form field that is set aside runs no script',
    find: 'if (subtype !== PdfAnnotationSubtype.WIDGET) return;\\n',
    replace: 'if (subtype !== PdfAnnotationSubtype.WIDGET || fieldIsAside(this, annotPtr)) return;\\n',
  },
  {
    // Without the Print flag a reader that goes by the rules (ISO 32000-1,
    // table 165), Acrobat among them, leaves a field off the paper: a form
    // made here printed with its answers missing (2026-12-31).
    why: 'a form field drawn here is printed by every reader',
    find: 'const widget = saveAnnotation;\\n        if (widgetFormHandle !== void 0) {\\n',
    replace: 'const widget = saveAnnotation;\\n        this.pdfiumModule.FPDFAnnot_SetFlags(annotationPtr, 4);\\n        if (widgetFormHandle !== void 0) {\\n',
  },
  {
    // PDFium turns a radio button on, never off: Undo of the first choice in
    // a question left it chosen (2026-12-31). The question is given the answer
    // "Off" instead, which takes the choice off every button of it; the button
    // is left first, or PDFium puts back what it held as it is left. Undo asks
    // this of the question's first button, whichever one was chosen: that it
    // is off already says nothing, only an answer of "Off" does.
    why: 'Undo of the first choice among radio buttons takes the choice off',
    find: 'field.value === annotation.exportValue;\\n              if (currentlyChecked !== desiredChecked) {\\n',
    replace:
      'field.value === annotation.exportValue;\\n' +
      '              if (field.type === PDF_FORM_FIELD_TYPE.RADIOBUTTON && !desiredChecked && (currentlyChecked || !field.value || field.value === "Off")) { ' +
      'this.pdfiumModule.FORM_ForceToKillFocus(formHandle); ' +
      'this.withWString("Off", (at) => this.pdfiumModule.EPDFAnnot_SetFormFieldValue(formHandle, annotationPtr, at)); ' +
      'return PdfTaskHelper.resolve(true); }\\n' +
      '              if (currentlyChecked !== desiredChecked) {\\n',
  },
  {
    // How many characters a field takes could be set and never taken off, by
    // Undo or by hand (2026-12-31): this PDFium has no way to take a number
    // off a box. None is written as 0, which the core takes off as the file
    // leaves the view, and which is read as none here.
    why: 'the most characters a field takes can be taken off again',
    find: 'if (textField.maxLen != null && textField.maxLen > 0) {\\n      this.pdfiumModule.EPDFAnnot_SetNumberValue(annotationPtr, "MaxLen", textField.maxLen);\\n    }\\n',
    replace:
      'const limit = textField.maxLen > 0 ? textField.maxLen : 0;\\n' +
      '    if (limit !== (this.readPdfWidgetAnnoField(formHandle, annotationPtr).maxLen ?? 0)) { markBox(this, annotationPtr, "limit"); ' +
      'this.pdfiumModule.EPDFAnnot_SetNumberValue(annotationPtr, "MaxLen", limit); }\\n',
  },
  {
    why: 'a field that says it takes 0 characters takes any number of them',
    find: 'maxLen = this.pdfiumModule.pdfium.getValue(floatPtr, "float");',
    replace: 'maxLen = this.pdfiumModule.pdfium.getValue(floatPtr, "float") || void 0;',
  },
  {
    // Whatever changed about a drop-down or a list, its place too, the engine
    // wrote its options again by their words alone: what each stands for
    // ("S" for "Small") was lost, and of several chosen all but the first
    // (2026-12-31). Options that are the ones it has are not written; for
    // ones that were changed, the core puts back what they stand for
    // (`rebase.rs`).
    why: 'moving a drop-down lost what its options stand for',
    find: 'const options = field.options ?? [];\\n    if (options.length > 0) {\\n',
    replace:
      'const options = field.options ?? [];\\n' +
      '    const held = this.readPdfWidgetAnnoField(formHandle, annotationPtr);\\n' +
      '    const sameWords = options.length === (held.options ?? []).length && options.every((option, i) => option.label === held.options[i].label);\\n' +
      '    if (sameWords && (field.value ?? "") === (held.value ?? "") && options.every((option, i) => !!option.isSelected === !!held.options[i].isSelected)) return true;\\n' +
      '    if (sameWords) return this.withWString(options.find((option) => option.isSelected)?.label ?? field.value ?? "", (at) => this.pdfiumModule.EPDFAnnot_SetFormFieldValue(formHandle, annotationPtr, at)) || true;\\n' +
      '    if (options.length > 0) {\\n',
  },
];

/**
 * What the queue in front of the engine's worker needs. Everything the view asks of PDFium waits
 * there, one call at a time. Scrolling asks for each page's comments and letters as it goes by,
 * and nothing takes that back when the page has gone: after a scroll through 2,000 pages, 3,938
 * such reads stood in the queue, ahead of the search and of the page now on screen, and a search
 * that takes PDFium three seconds took 78 (measured 2026-12-31, `docs/testing/benchmarks.md`).
 */
export const QUEUE_PATCHES: EmbedPatch[] = [
  {
    why: 'what a page shows on top of itself waits in the background tier, never ahead of an edit or a save',
    find: 'operation:"getPageGeometry"}},{priority:u.MEDIUM}',
    replace: 'operation:"getPageGeometry"}},{priority:u.LOW}',
  },
  {
    why: 'the same for the pictures of its comments, asked for alone or through the encoder',
    find: 'operation:"renderPageAnnotationsRaw"}},{priority:u.MEDIUM}',
    replace: 'operation:"renderPageAnnotationsRaw"}},{priority:u.LOW}',
    count: 2,
  },
  {
    why: 'calls asked for in one go are one burst',
    find: 'const s={id:n,priority:i,',
    replace:
      'this.burstOpen||(this.burstOpen=!0,this.burst=(this.burst??0)+1,queueMicrotask(()=>{this.burstOpen=!1}));' +
      'const s={id:n,burst:this.burst,priority:i,',
  },
  {
    why: 'in the background tier the newest burst goes first: the page on screen, then the search, then pages gone by',
    find: 'defaultRank(e){return 0}',
    replace: 'defaultRank(e){return e.priority>0?0:e.burst}',
  },
  {
    // The time was read from the start of the call's id, which is a random UUID in every browser
    // we ship to. About one id in forty reads as a number, and that call went behind all later
    // ones of its tier: an edit behind the save that came after it. The sort is stable, so equal
    // calls keep the order in which they were asked for.
    why: 'calls of one tier run in the order they were asked for',
    find: 'return r!==i?i-r:this.extractTime(e.id)-this.extractTime(t.id)',
    replace: 'return i-r',
  },
];

/** Applies every one of `patches` to `code`; throws when one does not match as often as it should. */
function applyPatches(code: string, patches: EmbedPatch[]): string {
  let out = code;
  for (const patch of patches) {
    const found = out.split(patch.find).length - 1;
    const expected = patch.count ?? 1;
    if (found !== expected) {
      throw new Error(`EmbedPDF patch (${patch.why}): expected ${expected} of ${patch.find}, found ${found}`);
    }
    out = out.split(patch.find).join(patch.replace);
  }
  return out;
}

/** Applies every patch to `code`, the viewer bundle; throws when one does not match as often as it should. */
export function patchEmbed(code: string): string {
  return applyPatches(code, EMBED_PATCHES);
}

/** Applies every engine patch to `code`, the chunk that holds the engine's worker; throws like `patchEmbed`. */
export function patchEngine(code: string): string {
  return applyPatches(code, ENGINE_PATCHES);
}

/** Applies every queue patch to `code`, the chunk that holds the queue; throws like `patchEmbed`. */
export function patchQueue(code: string): string {
  return applyPatches(code, QUEUE_PATCHES);
}

/** The chunk of `@embedpdf/snippet` that holds its interface. */
export const isEmbedBundle = (id: string) =>
  /[\\/]@embedpdf[\\/+]snippet[@\\/][^?]*[\\/]dist[\\/]embedpdf-[A-Za-z0-9_-]+\.js$/.test(id.split('?')[0] ?? '');

/** The chunk of `@embedpdf/snippet` that holds its engine's worker, as source. */
export const isEngineWorker = (id: string) =>
  /[\\/]@embedpdf[\\/+]snippet[@\\/][^?]*[\\/]dist[\\/]worker-engine-[A-Za-z0-9_-]+\.js$/.test(id.split('?')[0] ?? '');

/** The chunk of `@embedpdf/snippet` that holds the queue in front of the engine. */
export const isQueue = (id: string) =>
  /[\\/]@embedpdf[\\/+]snippet[@\\/][^?]*[\\/]dist[\\/]browser-[A-Za-z0-9_-]+\.js$/.test(id.split('?')[0] ?? '');

const transform = (code: string, id: string) => {
  if (isEmbedBundle(id)) return { code: patchEmbed(code), map: null };
  if (isEngineWorker(id)) return { code: patchEngine(code), map: null };
  if (isQueue(id)) return { code: patchQueue(code), map: null };
  return null;
};

/**
 * The patches, for a build and for the dev server's own modules. Add
 * `embedPatchesForDeps()` to `optimizeDeps.rolldownOptions.plugins` too: the
 * dev server pre-bundles EmbedPDF, and those bundles skip this plugin.
 */
export function embedPatches(): Plugin {
  let building = false;
  let patched = false;
  let engine = false;
  let queue = false;
  return {
    name: 'warraq:embedpdf-patches',
    enforce: 'pre',
    configResolved(config) {
      building = config.command === 'build';
    },
    transform(code, id) {
      const out = transform(code, id);
      if (out && isEngineWorker(id)) engine = true;
      else if (out && isQueue(id)) queue = true;
      else if (out) patched = true;
      return out;
    },
    buildEnd(error) {
      // A new EmbedPDF that splits its bundle differently must not ship unpatched.
      if (building && !error && !patched) {
        this.error('EmbedPDF patches: the viewer bundle was never seen (@embedpdf/snippet dist/embedpdf-*.js)');
      }
      if (building && !error && !engine) {
        this.error("EmbedPDF patches: the engine's worker was never seen (@embedpdf/snippet dist/worker-engine-*.js)");
      }
      if (building && !error && !queue) {
        this.error("EmbedPDF patches: the engine's queue was never seen (@embedpdf/snippet dist/browser-*.js)");
      }
    },
  };
}

/** The same patches for the dev server's dependency pre-bundling. */
export function embedPatchesForDeps(): { name: string; transform: typeof transform } {
  return { name: 'warraq:embedpdf-patches-deps', transform };
}
