# `@warraq/core` — JS/WASM interface contract (Phase 1)

Produced by `pnpm build:core` (wasm-pack, target `web`) into
`packages/ui/src/core-wasm/` as `warraq_core.js` + `warraq_core_bg.wasm` + types.
The same Rust API is exposed natively to Tauri commands.

```ts
export default function init(input?: InitInput): Promise<InitOutput>; // must be awaited once
export function version(): string;                                       // e.g. "0.1.0"

export class RenderedPage { readonly width: number; readonly height: number; readonly rgba: Uint8Array; free(): void; }
export class TextLine   { readonly text: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly direction: "rtl" | "ltr"; free(): void; }

export class ParagraphInfo {
  readonly index: number;
  readonly text: string;                       // its lines run on as one, with a space between them; `\n` where its writer ended a line (an address, a letter's head)
  readonly x: number; readonly y: number; readonly width: number; readonly height: number;
  readonly direction: "rtl" | "ltr";
  readonly alignment: "start" | "end" | "center" | "justify";
  readonly fontSize: number; readonly lineCount: number;
  // The face the file names for the paragraph (the font most of its runs use):
  readonly fontFamily: string;                 // sanitised: letters, digits, spaces, hyphens, ≤ 64 chars; "" when the file names none
  readonly fontWeight: number;                 // 100–900
  readonly fontItalic: boolean;
  readonly fontClass: "serif" | "sans" | "unknown";
  readonly ownFont: boolean;                   // its own font can draw the text it has now (never for right-to-left text)
  readonly movable: boolean;                   // false for a scan's words, unseen over its picture or hidden under it: the printed ones would stay behind
  readonly added: boolean;                     // a block of its own: words that were added, changed or moved (read from the file, not remembered)
  readonly run?: number;                       // how wide its lines run from their start edge before they wrap; none: on into the free room (`text.room`)
  readonly reach: Float32Array;                // [left, top, right, bottom]: how far outside the box its letters and marks are drawn from (0 when within it)
  free(): void;
}

export class Document {
  static open(bytes: Uint8Array, password?: string): Document; // throws Error(message) on failure
  page_count(): number;
  page_size(index: number): Float32Array;                       // [width_pt, height_pt] after /Rotate
  render_page(index: number, scale: number): RenderedPage;     // RGBA8, premultiplied alpha over white
  extract_text(index: number): string;                          // logical-order text, lines joined by "\n"
  text_lines(index: number): TextLine[];                         // for selection/highlight overlays
  search(query: string): Uint32Array;                            // page indices with Arabic-aware normalization
  metadata(): string;                                            // JSON: {title, author, producer, creator, pages, encrypted}

  // editing (Phase 2)
  paragraphs(index: number): ParagraphInfo[];                    // device space, same coordinates as text_lines; blocks (`added`) among them where they are read, the first 1000 of a page
  replace_paragraph(index: number, para: number, text: string, font: Uint8Array): string; // JSON {lines_drawn, font_substituted, shrunk, overflowed, font_size}
    // font EMPTY: redraw in the paragraph's OWN font resource by its own character codes (same size and
    //   colour, nothing embedded; font_substituted false). Only left-to-right text whose every character
    //   the document's font already has (Latin, Greek, Cyrillic, digits, punctuation — never Arabic);
    //   otherwise throws "E_OWN_FONT: …" with nothing changed, and the host calls again with a font.
    // font given: shaped and embedded as a subset (an installed, downloaded or bundled face the host chose).
    // The same work as `text.replace` below, which also says where the paragraph is afterwards.
  add_text(index: number, x: number, y: number, size: number, text: string, font: Uint8Array): void; // as `text.add`
  save(): Uint8Array;                                            // incremental update over the original bytes

  // tool operations (ADR-0008): one entry point for every tool's work
  call(op: string, args: string, blobs: Uint8Array[]): CallReply; // op "<tool>.<operation>", args JSON
  free(): void;
}

export interface CallReply { readonly json: string; readonly blobs: Uint8Array[]; free(): void }
export function call_static(op: string, args: string, blobs: Uint8Array[]): CallReply; // no open document
```

Tool operations (`warraq-core/src/tools`), all answering JSON plus bytes:

| op | args | answer |
|---|---|---|
| `pages.rotate` | `{pages: number[], quarterTurns: number}` (1 = 90° clockwise) | `{pageCount, pageSizes}` |
| `pages.reorder` | `{order: number[]}` (`order[k]` = current index of the page that becomes page k) | `{pageCount, pageSizes}` |
| `pages.delete` | `{pages: number[]}` (never every page) | `{pageCount, pageSizes}` |
| `pages.insert_blank` | `{at: number, like: number}` (size and rotation of page `like`) | `{pageCount, pageSizes}` |
| `pages.crop` | `{pages: number[], margins: {top, right, bottom, left}}` (points, as each page is shown) | `{pageCount, pageSizes}` |
| `pages.resize` | `{pages: number[], width, height}` (points, the paper as a portrait sheet) | `{pageCount, pageSizes}`: each page scaled to fit and centred, a landscape page on the sheet turned |
| `pages.trim_margins` | `{pages: number[], padding?: number}` (points of white kept around what is printed; default 6; blank pages are left alone) | `{pageCount, pageSizes}` |
| `file.rebase` (static) | `{password?: string}` + the file as opened + the same file written whole by another engine (PDFium, through EmbedPDF) | `{rebased: bool}` + the file's own bytes with the changes appended, when `rebased` (not when the protection differs) |
| `font.check` (static) | `{text: string, family?: string}` + a font file a host found for an edit (installed, or downloaded from the open library) | `{usable: bool, reason: null \| "not-a-font" \| "too-large" \| "not-truetype" \| "not-embeddable" \| "other-family" \| "missing-glyphs", family, weight, italic, variable}` — usable only when the bytes are a TrueType-outline font (≤ 32 MB) of that family, whose licence bits (`OS/2.fsType`) allow embedding a subset, with a glyph for every character of `text` |
| `pages.for_paper` | `{}` | `{pageCount, pageSizes}`: what the file marks for paper only (annotation flags Print and NoView together) is drawn by `render_page` from here on, which otherwise draws a page as a screen shows it. For a copy about to be printed; never save it |
| `pages.insert_file` | `{at: number, password?: string}` + the other file (its pages go in at `at`, with their form fields) | `{pageCount, pageSizes}` |
| `pages.places` | `{}` | `{pages: [{id, left, top}]}`, in the order of the pages: the number of each page's own object, which stays with it when pages move, go, come in or a change is undone, and its crop box's top left corner in user space (what boxes "from the top-left of the page as stored" are measured from). Changes nothing |
| `pages.extract` | `{pages: number[]}` (in that order) | `{pageCount}` + the new file |
| `pages.combine` (static) | `{passwords?: (string\|null)[]}` + one blob per file | `{pageCount}` + the new file |
| `compare.text` (static) | `{olderPassword?, newerPassword?, ignoreMarks?: bool, unifyLetters?: bool, context?: number (default 8, at most 50)}` + the older PDF + the newer one | `{olderPages, newerPages, olderWords, newerWords, added, removed, inserted, deleted, replaced, pages: [{page, inOlder, inNewer, added, removed, passages: [{before, after, parts: [{kind: "same"\|"removed"\|"added", text, change?}]}]}], changes: [{page, kind: "inserted"\|"deleted"\|"replaced", removed, added, removedWords, addedWords, passage}]}` — every page read in logical order (`extract_text`) and compared with the page in the same place of the other, word by word (Myers' shortest edit script, a matching run shorter than the changes either side joined into one change; past 2000 edits a stretch is one change), the rules of `packages/ui/src/compare` (`compare.rs` says which); `added`/`removed` count words, `inserted`/`deleted`/`replaced` count places; pages only one version has are wholly inserted or deleted |
| `compare.visual` (static) | `{olderPassword?, newerPassword?, pages?: number[] (zero-based, at most 64), width?: pixels (default 480)}` + the two PDFs | `{olderPages, newerPages, pages: [{page, boxes: [{x, y, w, h}]}]}` — each page both versions have (or each listed) drawn `width` wide and compared in 8-pixel cells (a pixel differs past 48 of 255 in luminance, a cell when 3 % of its pixels do; cells within two of each other merged, largest first); boxes are fractions of the page from its top-left; a page of another shape, or one side that cannot be drawn, is the whole page |
| `marks.add` (static) | `{password?, mark, pages?: number[], replace?: bool (default true), replaceIds?: number[], fontBlob?, imageBlob?}` + the PDF, then the font and/or the PNG/JPEG at those blob indices. `mark`: `{kind: "watermark"\|"header"\|"footer"\|"pageNumber"\|"bates", text?, imageWidth?, position?: "topLeft"…"bottomRight"\|"center"\|"tiled", slots?: [start, centre, end], direction?: "auto"\|"rtl"\|"ltr", format?: "plain"\|"ofTotal"\|"pageOfEnglish"\|"pageOfArabic"\|"roman", start?, skipFirst?, prefix?, suffix?, width?, size?, color?: "#rrggbb", opacity?, rotation?, marginX?, marginY?, front?, numerals?: "western"\|"arabic", date?, fileName?, modified?}`; tokens `{page}` `{pages}` `{date}` `{file}` | `{id}` + the file with the mark, as an incremental update |
| `marks.preview` (static) | as `marks.add`, plus `{page, scale}` | `{width, height}` + RGBA of that page with the mark |
| `marks.list` (static) | `{password?}` + the PDF | `{marks: [{id, kind, front, spec, pages}]}` (`spec` is the `mark` it was made with) |
| `marks.remove` (static) | `{password?, ids?: number[], pages?: number[]}` (empty: all) + the PDF | `{removed}` + the file |
| `marks.text` (static) | `{password?, page}` + the PDF | `{marks, page}`: what Warraq's page marks on the page say, and what the page says without them (other programs' artifacts are part of the page) |
| `images.list` | `{page}` (also static, with `password?` + the PDF) | `{images: [{id, matrix, clip, pixels, inline, inForm, shared}]}`; `matrix` takes the unit square onto the page as shown (points, y down); `shared`: the bytes that draw it draw it elsewhere too (a form used twice or on another page, a content stream two pages list), so it is not edited. `E_EDIT` for a page past the walk's bounds |
| `images.add` (static) | `{password?, page, matrix}` + the PDF + the picture | `{id}` + the file with the picture placed, as an update — what the phone remote's signature uses on a file the editor does not own |
| `images.add` | `{page, matrix}` + the PNG/JPEG | `{id}` |
| `images.transform` | `{page, id, matrix, clip?: [u0, v0, u1, v1]}` | `{images}`; a picture in a form may not leave the form's `/BBox` (`E_EDIT`) |
| `images.replace` | `{page, id}` + the PNG/JPEG (fitted inside what showed) | `{images}` |
| `images.delete` | `{page, id}` | `{images}`; the picture leaves the page's (or form's) resources too when nothing else there draws it — `images.replace` likewise for the old one |
| `text.add` | `{page, x, y, size, text, color?: [r, g, b] (0 to 1; black without it), width?}` + a font | `{para}`: words put on the page as a block of their own, `x` the edge their lines start at (the right one for Arabic), `y` the top of the first. `\n` starts a line, an empty one keeps its row; `width` is how far a line runs before it wraps. Never made smaller, whatever is printed under them. `E_EDIT` for a place off the page, and for letters under 0.5 or over 4000 points |
| `text.move` | `{page, para, by: [dx, dy]}` | `{para}`: the paragraph as it looks and reads, somewhere else. One of the page's own is lifted out of what clipped it and becomes a block; a block moves by its matrix alone. `E_PICTURE` when `movable` is false, `E_EDIT` when nothing of it would stay on the page |
| `text.scale` | `{page, para, factor}` (0.2 to 5) | `{para, fontSize}`: larger or smaller about its start edge and its top, nothing laid out again; refused as `text.move` is |
| `text.delete` | `{page, para}` | `{}`; words that are part of a picture are covered in the colour round them, `E_PICTURE` where no one colour can |
| `text.replace` | `{page, para, text, by?: [dx, dy], width?, asTyped?: bool}` + a font, or none for the paragraph's own (`E_OWN_FONT` when that cannot draw the text, as for `replace_paragraph`) | `{para, linesDrawn, fontSubstituted, shrunk, overflowed, fontSize}`. Without `width` one line runs on into the free room beside it and several keep the width they had; more lines go down into the room below, and the letters are made smaller (`shrunk`) only when that is used up. With `width` the lines are that wide and the letters keep their size, whatever they run down over (`overflowed`: off the page; without `width`: no size down to six tenths fits, so it stands on what is under it). `\n` starts a line. Each word keeps the look it had (its font, colour and size, bold, leaning, raised), and a new one has that of the word it stands for. Words that are unseen over a drawing or a picture of them are written as what is seen there looks, and that is taken away or covered. A number that stayed is set so that it is seen as it was, whatever stands before it now (`text.numbers`); with `asTyped` the text is set just as it is given, for a host whose box has seen to that. A link that lies close round some of the words goes where they go, here and in `text.move` and `text.scale`, and is taken off with them |
| `text.room` | `{page, para}` | `{width, height, runsAsSet}`: how far a line may run from the start edge, and the paragraph from its top, before it meets other ink, a picture's edge or the margin the page's other text keeps; `runsAsSet`: words that `text.replace` puts there run in the paragraph's `direction` whatever script they are in ("GB 16" in the cell of an Arabic table), and otherwise a text in one script alone runs its own way from the same edge |
| `text.numbers` | `{page, para}` | `{numbers: [{from, to, arabic, latin, first}]}`: the numbers of a paragraph's text that turn round when something else stands before them ("2026-05-14" runs from the right after an Arabic letter), and what to type for each to be seen as it is: after an Arabic letter, after another one, with none before it in its line. `from` and `to` count UTF-16; the three are as long as what they stand for. In the order they stand, and a number of several groups before those of its groups that turn round by themselves, for when it is not whole any more |
| `links.list` | `{page}` (also static) | `{links: [{id, rect: [x, y, w, h], to: {uri} \| {page} \| {}}]}`; `id` is `"n.g"`, or `"#k"` for a link written straight into `/Annots` at place `k` (changed and removed in place) |
| `links.add` | `{page, rect, to: {uri} \| {page}}` (only `http`, `https`, `mailto`, at most 4096 bytes, nothing that hides itself — controls, bidi and other invisible format characters; see `allowed_uri`) | `{links, id}` |
| `links.update` | `{page, id, rect?, to?}` | `{links}` |
| `links.remove` | `{page, id}` | `{links}` |
| `redact.find` | `{query?: string, patterns?: ("email"\|"phone"\|"nationalId"\|"iban"\|"card"\|"date")[], custom?: string, pages?: number[]}` — words Arabic-aware as `search`, over all the page's text (running heads, footers and page marks included); `custom` is a Rust `regex` (≤ 1000 chars, compiled within size limits) | `{matches: [{page, text, before, after, kind, pageMark, rects: [{x, y, width, height}]}], total}` — `pageMark` for a match in a page mark محرر PDF drew; overlapping hits merged; rects are the glyph boxes in points from the top-left of the page as stored (before `/Rotate`), turned lines' included, each made to hold all that its letters paint and to keep off the letters beside it (not for text one cannot see; on a slanted line a word is several small boxes along it, which keep off the letters beside and above it, or one box round the whole word where a picture lies under it or its shadow is a soft one), and where the words have a shadow to hold the middle of each letter of it too, off the letters beside and off their shadows where one box can be; empty when the reader cannot place the glyphs (never guessed); at most 5000 listed |
| `view.search` | `{query: string, matchCase?: bool, wholeWord?: bool}` — Arabic-aware as `search`: diacritics ignored, alef, taa marbuta, yaa and digit forms unified; case ignored unless `matchCase` | `{matches: [{page, text, before, after, truncatedLeft, truncatedRight, rects: [{x, y, width, height}]}], total}` — the search in EmbedPDF's view; `before`/`after` are whole words of the hit's line; rects as `redact.find`'s, as tall as the line; at most 5000 listed |
| `view.text` | `{page, boxes: [{x, y, width, height}]}` — boxes in points from the top-left of the page as stored, as EmbedPDF measures glyphs (at most 100 000) | `{text, lines, twice}` — the chars whose centre is in a box, in logical order, one line of the page per line: what Copy puts on the clipboard in EmbedPDF's view; `twice`: one of them is drawn a second time as its own shadow, which `text` has once and PDFium's text may have twice |
| `view.lines` | `{page}` | `{lines: [{text, x, y, width, height, direction, spans: [[x0, x1]]}]}` — the page's lines as `text_lines` has them, with where each char of `text` (a code point) was drawn, left to right; `spans` is empty for a turned line: what cuts a line where a form's boxes stand in it |
| `redact.inspect` (static) | `{password?}` + the file | `{findings: [{kind, count, details}], revisions, unreachable, signed, protected}`; kinds: metadata, scripts, attachments, comments, forms, hiddenLayers, bookmarks, thumbnails, privateData, links, hiddenText; each detail one of `{word, count}` (the core's own term: invisible, white, offPage, JavaScript, OpenAction, AA, Actions, Fields, XFA, XMP), `{subtype, count}` (an annotation kind), `{property, value, date}` (an Info entry; `date` ISO 8601 for CreationDate/ModDate) or `{name}` (from the file) |
| `redact.apply` (static) | `{password?, marks: [{page, rects: [{x, y, width, height}]}], fill?: "#rrggbb" \| null (default black)}` + the file — rects as `redact.find` answers them (points from the top-left of the page as stored) | `{pages, glyphs, runs, images, imagesRemoved, paths, annotations, comments, fields, bookmarksSaying, propertiesSaying, signed, size}` (the two before last: how many bookmarks, and properties of the document, still say words that were under a mark; they stay, for the host to tell) + the file **written whole** with what lay under the marks taken out (`warraq_pdf::redaction`): each glyph whose box (as it stands on a slanted line, not the upright box round it) has its middle or two fifths of its area under a mark cut from its string, an adjustment its width in its place (so the rest of the line stays where it was; a glyph with no advance goes with the letter it is drawn for); a font whose advances are guesses (no `/Widths` and not one of the 14) loses the whole run (`runs`); marked content round cut text loses `/ActualText`, `/Alt` and `/E`, wherever they are written, and so do the structure elements holding its `/MCID` or an annotation that went (those keep only what they are and where they stand, and of their attributes and classes what is not words; the `/ID` of the one that holds it goes too); the same round a shape or a picture that lost something, or a box seen through a mask or painted with a pattern that did; the form's `/XFA`, a second copy of its words and values, is dropped; pictures under a mark drawn from a copy with those pixels — and the soft and stencil masks' — painted out (`images`), whatever they are packed with (JPEG in any inks, JPEG 2000, JBIG2, CCITT, LZW, Flate); the copy is exact, or a JPEG of quality 95 where the original was a lossy picture and the exact copy would be over twice that size; a picture that cannot be read, or is larger than the limits in `redaction/samples.rs`, is not drawn (`imagesRemoved`); in a picture that only says how much of a colour is seen (a soft mask, a picture's own `/SMask`) the blurred glow or shadow of redacted letters goes past the mark too, as far as the hill of brightness it belongs to has nearly all of itself under it, and the next word's stays (`redaction/glow.rs`); drawn paths outline by outline: one with a quarter or more of it under a mark taken out, but a plain shape (a box, a rule, a border, one outline without a dent: a table cell's colour) stays, cut off at the mark only where the mark hides its end, and so does a larger shape behind the words (an arrow, a ribbon, a frame, its hole with it), drawn straight where it turns under the mark (`redaction/shapes.rs`); a tiling pattern (a picture as a background) loses what the marks cover of its cell, unless a repeat of it is seen whole elsewhere (`redaction/patterns.rs`); a picture or form that no page draws any more is dropped from every list that still names it (`redaction/drawn.rs`); forms, tiling patterns and soft masks (from the page's graphics states and the forms') drawn over a mark walked and drawn from a copy; annotations over a mark removed, and fields whose last widget they were (`annotations`; of those, `comments` and the form's boxes, `fields`): over it is a quarter of the one on the other, of the lines a highlight marks, or a line of a drawing that is not filled crossing it; the page's `/Thumb`, `/PieceInfo` (page marks' and OCR layers' words), `/Metadata`, `/AA`, `/AF` and words under unknown keys dropped, and what its list names and nothing on it draws or uses; a box of `fill` painted over each mark; no earlier revision and nothing unreferenced. `{refused: "protected"}` for a protected file. For hosts that keep their own marks (iOS, several files at once) |
| `redact.applyWaiting` (static) | `{password?, names?: string[] \| null}` + the file with redactions waiting in it, as the page view and Acrobat write them (`/Redact` annotations: `/QuadPoints`, or `/Rect` for an area drawn by hand); `names`: the `/NM` of those to apply, all of them when left out | as `redact.apply`, with `applied` (how many), + the file written whole: each is taken out as `redact.apply` does it and its own look (`/RO`, else `/IC`) drawn in its place; one drawn by hand also takes every letter whose ink it touches; those not named stay waiting. A protected file keeps its protection. `{applied: 0}` and no file when none of them waits. What the web and desktop apps' Apply does |
| `redact.scrub` (static) | `{password?, remove: kind[]}` + the file | `{size}` + the file written whole without them, with no earlier revision and nothing unreferenced; `{refused: "protected"}` for a protected file |
| `outline.list` (static) | `{password?}` + the file | `{bookmarks: [{title, depth, page \| null, outside, open, children}]}` — `outside` for an entry that leaves the file (a web address, another file, a program); one with no page that is not is a heading |
| `attachments.list` / `.get` (static) | `{password?, key?}` + the file | `{attachments: [{key, name, description, size, mime, page \| null}]}` / `{name, size}` + the attachment's bytes (never opened) |
| `attachments.add` / `.remove` (static) | `{password?, name, description?}` + the file + the new file / `{password?, key}` + the file | the file with it, or without it, as an update |
| `comments.list` (static) | `{password?}` + the file | `{notes: [{page, text, author \| null}]}` — each page's comments (sticky notes and any markup with text; not form fields, links, pop-ups or attachments), for the phone remote's presenter notes; at most 2000, each cut to 4000 characters |
| `layers.list` (static) | `{password?}` + the file | `{layers: [{id, name, visible, locked, print, export}], order: [{id \| label, children}]}` |
| `layers.show` (static) | `{password?, visible: id[]}` + the file | a copy whose default configuration shows exactly those (locked layers keep theirs), as an update |
| `layers.restore` (static) | `{password?, rebase?: bool}` + the file with its own visibility + the same file as it stands | the second with the first's visibility — as an update of the first when `rebase` |
| `protect.inspect` (static) | `{password?}` + the PDF | `{protected: bool, method?: "aes-256"\|"aes-128"\|"rc4-128"\|"rc4-40"\|"none", revision?, keyBits?, encryptMetadata?, permissions?: {print, copy, change}, opensWithoutPassword?, readable?}` — read from `/Encrypt`, which is in the clear, so it answers for a file whose password we do not have; `opensWithoutPassword` for a file protected only by an owner password |
| `protect.set` (static) | `{password?, openPassword, ownerPassword?, permissions?: {print, copy, change} (default all), encryptMetadata?: bool (default true)}` + the PDF | as `protect.inspect` + the file written whole, protected with AES-256 (the standard security handler at `/R 6`, the password taken as UTF-8, so Arabic works); the file's own bytes are not touched — the host saves. `ownerPassword` left out: one is drawn at random and dropped, so nobody can lift the permissions. `E_PASSWORD_EMPTY`, `E_PASSWORD_LONG` (over 127 bytes, never cut), `E_PASSWORD` for the wrong `password`. Protection cannot be an incremental update: it covers every object already in the file |
| `protect.remove` (static) | `{password?}` + the PDF | `{protected: false}` + the file written whole, in the clear; `E_EDIT: E_PROTECT` for a file that is not protected |
| `signatures.verify` (static) | `{password?, now}` (Unix seconds) + the PDF, then certificates the person trusts (DER) | `{signatures: [...], emptyFields, certified, dss}`: per signature its status (`valid`, `untrusted`, `modified`, `invalid`, `unchecked` past the 30th), `signedBy` (the certificate's name) and `claimedName` (the unverified `/Name`), integrity, chain and trust (`trusted`, `webRoot` — one of Mozilla's roots, which vouch for web sites, not signers — `untrustedRoot`, `incomplete`, `broken`) with `purposeOk`, timestamp (`valid`, `trusted`), revocation, changes after it, problem codes, `trustCandidate`. See `warraq-sign/src/chain.rs` for the trust policy |
| `signatures.identity` (static) | `{p12Password, now?}` + a .p12/.pfx | `{name, issuer, notAfter, validNow, key, rsa, canSign}`; `E_P12_PASSWORD` for a wrong password |
| `signatures.sign` (static) | `{password?, p12Password, field?, page, rect?, lines, image?: {width, height}, name?, reason?, location?, contact?, time, offsetMinutes, certify?: 1\|2\|3, lockFields, pss, timestamp}` + the PDF, the .p12, a font for a visible signature, the picture's RGBA | `{done: true}` + the signed file; with `timestamp`, `{done: false}` + the prepared file, the signature and the RFC 3161 request for the host to send |
| `signatures.finish` (static) | the prepared file, the signature, the request, the authority's answer | `{done: true}` + the signed file; `E_TSA` for an answer that is not for this request |
| `signatures.prepare_document_timestamp` / `finish_document_timestamp` (static) | `{password?}` + the PDF / the prepared file, the request, the answer | the file with room for a document timestamp and its request / the stamped file |
| `signatures.fetches` (static) | `{password?, now}` + the PDF, trusted certificates | `{fetches: [{url, kind: ocsp\|crl\|certificate, about}]}` + each OCSP request body (empty for a GET) |
| `signatures.add_validation` (static) | `{password?, now, kinds}` + the PDF, one answer per `kinds` entry, trusted certificates | `{certs, ocsps, crls, rejected}` + the file with them in `/DSS` |
| `signatures.certificates` (static) | a certificate file (DER, PEM, PKCS#7) | `{certificates: [...]}` + each one's DER |
| `standards.pdfa_validate` (static) | `{password?, level?: "2b"\|"2u"\|"3b"\|"1b"}` + the PDF | `{level, findings: {total, passed, items: [{clause, rule, detail, page \| null, object \| null}]}, rules: [{rule, clause}]}` — Warraq's own validator; `rules` is what it checks (ISO 19005-2/-3 clause numbers, -1 for 1b) |
| `standards.pdfa` (static) | `{password?, level?, now (ISO 8601), title?, faces: [{name, serif}]}` + the PDF, then one font per `faces` entry (substitutes for fonts the file does not carry) | `{level, findings, substituted: [{font, face, missing}], unicodeAdded, changes: [{kind, detail}], size}` (`protection` among the kinds when the file was protected: the copy opens without a password) + the copy, written whole and validated; `{refused: "signed"}` or `{refused: "level", reasons}` (1b: transparency, layers, jpeg2000, deepImages) |
| `standards.pdfx_validate` (static) | `{password?}` + the PDF | `{findings, rules: [{rule, clause}]}` (PDF/X-4, ISO 15930-7) |
| `standards.pdfx` (static) | `{password?, now, title?, condition?, bleed?: points, faces}` + the PDF, the printer's ICC output profile, the fonts | as `standards.pdfa` + the PDF/X-4 copy (PDF 1.6); `E_EDIT: E_PROFILE…` for a profile that is not a printer's |
| `standards.profile` (static) | an ICC profile | `{profile: false}` or `{profile: true, class, space, version, description, press}` (`press`: an output profile that converts both ways) |
| `standards.preflight` (static) | `{password?, minPpi?: 150, hairline?: 0.25}` + the PDF | `{items: [{check, severity: "error"\|"warning"\|"info", detail, pages}], sizes: [{width, height, pages}], fonts, images, truncated}` |
| `accessibility.plan` (static) | `{password?}` + the PDF | `{source: "structure"\|"reading", tagged, plan: {lang, title, pages: [{width, height, blocks: [{role, rect: [x0, y0, x1, y1], lang, alt, list, cells, pagination, text}]}]}}`; rects in points on the page as shown, y down; roles `H1`–`H6`, `P`, `LI`, `Table`, `Figure`, `Caption`, `Artifact` |
| `accessibility.tag` (static) | `{password?, plan}` (as `plan` answers, reordered or relabelled) + the PDF | `{elements, sequences, artifacts, spans, annotations, bookmarks}` + the tagged file, as an update; the old structure is replaced |
| `accessibility.check` (static) | `{password?}` + the PDF | `{checks: [{id, clause, wcag, status: "passed"\|"failed"\|"warning"\|"manual", detail, pages, fix}]}` |
| `accessibility.fix` (static) | `{password?, fixes: ("title"\|"displayTitle"\|"language"\|"tabOrder"\|"fieldTooltips"\|"bookmarks")[], title?, lang?}` + the PDF | `{applied: {fix: count}}` + the file, as an update |
| `accessibility.figures` (static) | `{password?}` + the PDF | `{figures: [{id: "n g", page, rect \| null, alt}]}` |
| `accessibility.alt` (static) | `{password?, alts: [{id, alt}]}` + the PDF | `{set}` + the file, as an update |
| `export.tables` | `{page}` | `{items: [...]}` top to bottom: `{kind: "table", ruled, direction, widths: number[] (points, left to right), left?, top?, heights?, rows: (({text, rows, columns, box?}) \| null)[][]}` (`null` where a merged cell covers; no `left`, `top`, `heights` or `box` for a table read off a page set sideways) and `{kind: "line", text, direction, cells: [{text, x0, x1, direction}]}` — tables from the page's ruling lines (`RenderDoc::rulings`) or its columns of text, text in reading order |
| `export.lines` | `{page}` | `{lines: [{text, x, y, width, height, direction, font?: {family, weight, italic}, size?, links?, numbers?: [from, to][], baseline?, runs?: [{from, to, size, font?, color?, outline?, raised?, underline?, strike?}]}]}`: the page's lines as the editor has them, a line across a table's cells, a page's columns or the blanks of a form cut into a piece for each (Word and PowerPoint with the layout kept); `font` and `size` are what most of the line's own runs are set in, as the file names it (absent for a turned line or a font with no name; `italic` also for letters of an upright font that are made to lean, and `weight` 700 for bold that a browser made of a font without one); `runs` are the stretches of `text` set alike, `from` up to `to` in UTF-16 units, and with them `baseline` is where most of its letters stand, down the page (the box is the topmost letter's, which may be a raised 2); `color` as `RRGGBB`, `outline` the colour of a line round the letters in another colour than they are filled with, or the same as `color` where they are not filled at all (outline letters), `raised` 1 for a power and -1 for an index, `underline` and `strike` where the page draws a line under or through it (absent where the letters' places are not known); `numbers` are the stretches, in the same units, that stand from the left on the page ("14-05-2026", "+966 50 123 4567") and that a program setting the words again after an Arabic one would show from the right: it has to be told (`ui/src/export/numbers.ts`) |
| `export.picture` | `{page, scale, wordLines?}` | `{width, height, textHidden}` + RGBA of the page drawn without its text — text that clips (render modes 4–7) is kept, with what is painted through it (`warraq-pdf/src/textless.rs`); `textHidden` when all its text was invisible (a scan's text layer). `wordLines: false` takes out the lines under and through words that `export.lines` calls `underline` and `strike`, for text that is given its own; one the letters do not make whole (blanks to write on, half an Arabic word) stays |
| `create.document` (static) | `{page: {width, height, margins: [t, r, b, l], header?, footer?, border?}, blocks, header?, footer?, fonts: blobIndex[], fontNames?, pictures?: blobIndex[], title?, lang?, created?}` + the faces (TTF/OTF) and pictures (PNG, JPEG, GIF, BMP, WebP, TIFF). Blocks: `{type: "text", text \| runs: [{text, bold?, italic?, underline?, strike?, color?: "#rrggbb", link?, script?: "super"\|"sub", highlight?: "#rrggbb"}], size?, bold?, italic?, color?, align?: "start"\|"center"\|"end"\|"justify", dir?: "auto"\|"rtl"\|"ltr", spaceBefore?, spaceAfter?, indent?, marker?, keepWithNext?, spacing?, shade?, preserve?, typed?, tabs?: [{at, part?, align?: "start"\|"center"\|"end"\|"decimal", leader?: "."\|"-"\|"_"\|"·"}], tabEvery?, firstIndent?, border?: {top?, bottom?, start?, end?: {color, width, space?}, joined?}}` (`script`: smaller, and raised or lowered; `highlight`: a text marker; `typed`: a word processor's paragraph, each of its spaces kept and each tab sent to the next of its stops, and past the last of them to each multiple of `tabEvery` (36); otherwise a tab is a space. A stop's `at` is points from the side the paragraph starts on, or with `part` a share of the line from 0 to 1, and one past the edge is at the edge; `leader` fills the way to it; `firstIndent`, over `indent`, is negative for lines that hang and then `indent` is a stop too. `border`: lines round the paragraph, `space` points from it; `joined`: one frame with the paragraph before it), `{type: "table", rows: [{text, bold?, align?, dir?, span?, mergeUp?, fill?, color?, face?, blocks?, bare?, borders?: {top?, bottom?, start?, end?: {color, width}}, anchor?: "top"\|"middle"\|"bottom"}][], widths?, headerRows?, dir?, size?, ownBorders?, heights?: number[]}` (a cell's `blocks` — text, pictures, tables up to 8 deep, rules — are drawn in it in place of its `text`; `bare`: room in the row, with no box; `ownBorders`: only the `borders` its cells list are drawn, and no shade behind the header, where every cell otherwise has a thin grey box; a heading taller than a third of the page is not repeated; a cell merged down is drawn over all its rows; `heights`: points each row is at least tall, and `anchor`: where a cell's words stand in a row taller than they are), `{type: "image", index, width?, height?, align?}`, `{type: "frame", x, y, width, height, fill?, line?: {color, width}, inset?, anchor?: "top"\|"middle"\|"bottom", turn?, blocks}` (placed on the page, y down; `turn`: degrees clockwise about its middle), `{type: "drawing", shapes: [{steps, at, fill?: "#rrggbb", line?: {color, width, dash?: number[]}}], clip?: [x, y, width, height]}` (in a frame: shapes from its top-left corner, y down, over each other in their order and taking no room; `steps` is a letter each, `M` to a place, `L` a line to one, `C` a curve to one by two more, `Z` back to the start, and `at` those places as `x, y, x, y…`; a shape whose places do not add up is left out), `{type: "page", width, height, margins?, background?, border?: {top?, right?, bottom?, left?: {color, width, space?}, on?: "all"\|"first"\|"notFirst"}}` (`border`: a frame `space` points inside the page's edge, on all its section's pages or some), `{type: "columns", columns: [{width, gap?}], rtl?, line?, balance?, blocks}` (at most 45, in the order they are read and made to fit the text's width; `rtl`: the first on the right; `line`: one between them; `balance`: equally long where they end; what comes after goes under the longest), `{type: "columnBreak"}` (the next page where there are no columns), `{type: "section", header?, footer?, first?: {header?, footer?}, even?: {header?, footer?}, start?, numbers?: "lowerRoman"\|"upperRoman"\|"lowerLetter"\|"upperLetter"\|"arabicIndic"}` (`start`: its first page's number; other headers and footers from this page on, or from the next when text is on it already; `first` on its first page and `even` on pages of an even number in place of the others, empty or not), `{type: "pageBreak"}`, `{type: "rule"}`; the text starts under a header taller than the top margin and ends above such a footer, and a frame in either is placed on the page under everything else; `\uE000` / `\uE001` in a header or footer are the page number and count | `{pages, missingGlyphs, picturesLeftOut}` + the new PDF |
| `create.images` (static) | `{paper: "own" \| {width, height}, orientation?: "auto"\|"portrait"\|"landscape", margin?, title?, created?}` + the pictures, one page each (every page of a TIFF), upright by EXIF, JPEG unchanged | `{pages, leftOut: number[], tooLarge: number[], cutShort: number[]}` + the new PDF; all three are places in the list of pictures: those that could not be read at all, those of more than 72 million pixels (or 16,384 on a side), and those of which some pages (or parts of them) could not be read. With no picture left, `E_IMAGE_LARGE` when each was too large, else `E_IMAGE` |
| `forms.inspect` (static) | `{password?}` + the PDF | `{xfa: none\|static\|dynamic, order: name[], fields: [{name, type, value, tooltip, readOnly, maxLength, widgets: [{page, rect}], scripts: {keystroke, format, validate, calculate}, supported, format, range, calculate, options, optionLabels, states, editable}], documentScripts: text[], notRun: [{place, page?, field?, event, text}]}` — rects as shown, `[x0, top, x1, bottom]`; `options`: a list's export values, or what a check box's or radio's on `states` stand for (their `/Opt` entries, else the state names); `optionLabels`: what each of a list's options shows, in the same order (the same words where the form stores no other value for them); `editable`: a combo box that takes typed text; `maxLength`: the most characters a text field takes, null where it does not say |
| `forms.detect` (static, and on an open document without the PDF) | `{password?, pages?: number[], pictures?: bool (default true), words?: [{index, angle?, words: [{text, bbox: [x0, top, x1, bottom]}]}], taken?: name[]}` (every page when `pages` is empty) + the PDF | `{pages: [{index, width, height, picture: null \| {angle, words: page\|given\|none}, fields: [{kind: text\|checkbox\|date\|hijri\|signature, name, named, tooltip, rect, rtl, pattern, source, from: page\|picture, comb}]}]}`, names unique in the file: see “Blanks on a scanned form” below |
| `forms.create` (static) | `{password?, fields: [{page, kind, name, tooltip, rect, rtl, pattern?, options?, comb?}]}` + the PDF; `kind`: text, checkbox, radio, choice, date, hijri, signature — radio buttons under one name are one field, each button's `options[0]` what it stands for (its `/Opt` entry, state `0`, `1`, …); a choice is a combo box of `options`; `comb` (2 to 100) on a text or date field is a row of letter boxes: at most that many letters, one to a box (a date in boxes is kept as typed, with no slashes put in); `forms.fill` draws them one to a box, Arabic from the right | `{created: name[]}` + the file with the fields, as an update |
| `forms.fill` (static) | `{password?, values: [{name, value}]}` + the PDF + a font | `{filled, drawn}` + the file, as an update: text and list values in `/V` (a list's value must be one of its options unless it is editable), a check box on (`Yes` or its own state) or `Off`, a radio by its state or what it stands for, every button's `/AS` set; the form's calculations run; the written and recalculated fields' appearances drawn in the font (Arabic shaped). `E_EDIT: E_FIELD…` for a field that is not there, read-only, a signature, or a value it does not take |
| `forms.set_actions` (static) | `{password?, fields: [{name, format?: {kind: number\|percent\|date\|hijri, …} \| null, range?: {min?, max?} \| null, calculate?: {op, fields} \| {expression} \| null}]}` (a key left out is left as it is; `null` removes it) + the PDF + a font | `{ok: true, changed}` + the file, calculated values stored and drawn; or `{ok: false, error: {kind: noField\|cycle\|expression, …}}` and no file |
| `forms.check_expression` (static) | `{expression, fields: name[]}` | `{ok, uses?, typed?, error?: {kind: syntax\|unknownField\|empty\|tooLong, start, end, name?}}` |
| `forms.recalculate` (static) | `{fields: [{name, value, keystroke?, format?, validate?, calculate?, chosen?}], order, changed?, document?: text[]}` | `{normalized?, rejected?: {kind: number\|date\|hijri\|special\|range\|script, …}, values: {name: value}, shown: {name: {text, red}}}` — the built-in functions `warraq_pdf::forms::script` parses, and the form's own calculation, validation and format scripts through the bounded interpreter `warraq_pdf::forms::interp` (a subset of JavaScript read and walked in Rust: no `eval`, 400,000 steps a recalculation, no dates, `util`, network or files); `document` is `forms.inspect`'s `documentScripts`, the functions those scripts call; `values` holds every field a script changed; `chosen`, for a list or drop-down, is what the option it holds shows: when that field is `changed`, its own keystroke script runs as a reader runs it — once as the option is chosen (`event.willCommit` false, `event.change` the words, `event.changeEx` the stored value), once as it is committed — while a text field's own keystroke script is never run |
| `forms.drop_xfa` (static) | `{password?}` + the PDF | `{dropped}` + the file without `/XFA` (and `/NeedsRendering`), as an update |
| `forms.fix_appearances` (static) | `{password?, view?: bool}` + the PDF + a font, optionally + the file as it was opened (or an empty blob) + more fonts | `{fields, comments, settled}` + the file with Arabic and formatted values drawn, and, when more fonts are given, values and text boxes written since the file was opened that hold signs or letters the standard fonts lack (✓, ş, Cyrillic), or a value with letters the form's own embedded font was cut without; a field with one box for each letter has one in each box; and a drop-down drawn with the words of its chosen option where it was drawn with the value stored for them; when the opened file is signed, only annotations changed since are redrawn; unsigned, what is unchanged is kept only where its author drew it in fonts embedded in the file (a browser's unjoined Arabic in a system font is redrawn); text is made smaller, down to 4 pt, until all of it shows in its box. With `view` (the bytes come from the page view) it first carries out what the view marked on the form's boxes (`/ZoodField`: a field deleted, given back, renamed or linked; `warraq-pdf/src/forms/settle.rs`) and takes those marks off, leaving alone a mark that stood in the file as it was opened, and fields that shared a name there already; `settled` counts them, and an unprotected file with any is written whole, so that a deleted field is in no earlier part of it. `file.rebase` does the same |
| `forms.flatten` (static) | `{password?}` + the PDF + a font | `{fields}` + the file whole, every field's appearance drawn into its page (Arabic redrawn first, and an answer that has none given one), and with them signatures, stamps and words typed on the page (other comments stay), with no `/AcroForm` and no scripts; `E_EDIT: E_PROTECTED…` for an encrypted file, which would lose its password |
| `ocr.look` | `{page, scale}` | `{width, height}` + RGBA of the page, to read words off: drawn by the engine's own reader on every system, where `render_page` is painted by PDFium in the computer app. Both, and everything that reads a page's text, draw a comment or an answer that holds no picture of its own (`/AP`) from what it says |
| `ocr.add_text_layer` (static) | `{password?, pages: [{index, words: [{text, bbox: [x0, top, x1, bottom]}], angle?, replace?: bool, image?: blob index}], modified?: "D:…"}` + the PDF + a font + the cleaned-up pages (PNG/JPEG: the whole page as shown, its slant taken out; a page on its side or upside down stays so) | `{pages, words, skipped, images, imagesKept}` + the file with an invisible, shaped layer, as an update; `replace` takes Warraq's earlier layer on the page out first; `image` replaces a page that is one scanned picture (its words are then written level with it); the words are kept in the page's `/PieceInfo /Warraq` |
| `ocr.find_pages` (static) | `{password?, pages?: number[]}` + the PDF as it was read + the same PDF as it is now | `{found: [[then, now]], changed: number[], gone: number[]}`: where each page (zero-based; all when absent) is by now; `changed` (numbered as now) shows something else than it did, `gone` (numbered as then) is no longer there; marks, comments and fields put on a page do not change it |
| `ocr.layer_words` (static) | `{password?, pages?: number[]}` + the PDF | `{pages: [{index, angle, words: [{text, bbox}]}]}` — the words kept with each layer Warraq wrote (what an OCR correction starts from) |
| `library.open` (static) | `{}` + the index's bytes (no blob, or an empty one, for a new index) | `{handle, documents, words}` — an index held in memory behind a handle until `library.close`; `E_INDEX` for one that cannot be read |
| `library.add` (static) | `{handle, key, name?, kind?, modified?, bytes?, pages?, password?, now?, text?: [{page, text}]}` + the file's bytes (leave the blob out when `text` is given) | `{added, skipped?, pages, chars, date?, guessedKind, truncated}` — reads a PDF's text with Warraq's own reader; `text` is for the kinds the core does not open (Word, Excel, HTML, a scan the interface read with OCR) |
| `library.forget` (static) | `{handle, keys: string[], words?: bool}` | `{documents, forgotten?: keys}` — the files are never touched, only the index; with `words` only what is written in them goes, the files stay in the index with their tags until they are read again, and `forgotten` is which of the keys the index has |
| `library.search` (static) | `{handle, query, limit?, offset?, filters?: {kinds?, folders?, tags?, from?, to?, scannedOnly?}}` | `{total, hits: [{key, name, page, line, text, spans: [[start, length]], score, date?, kind, tags}]}` |
| `library.document` (static) | `{handle, key}` | `{key, name, kind, pages, chars, date?, tags, indexed, modified, bytes, path?}` |
| `library.tag` (static) | `{handle, key, add?: string[], remove?: string[]}` | `{tags}` — by hand; a tag taken off is remembered, so no rule puts it back |
| `library.rules` (static) | `{handle, set?: [{tag, words: string[], all?, enabled?, scope?: "text"\|"name"\|"both", kinds?}], apply?: bool}` | `{rules, tagged}` — read the tag rules, replace them, and run them over what is already indexed |
| `library.stats` (static) | `{handle}` | `{documents, pages, words, bytes, kinds: {kind: count}, tags: {tag: count}}` |
| `library.save` (static) | `{handle}` | `{bytes}` + the index's bytes, for the host to write where the person's data lives |
| `library.close` (static) | `{handle}` | `{}` |

## The Library (`tools/library`)

One search across a whole folder of files instead of the open one. The index is
a cache and never the documents: no file is read except through the bytes a
host hands over, nothing is written back to any file, and nothing reaches the
network.

**`key`** is the host's own stable name for a file — its full path on the
desktop, the folder handle's id plus the relative path in the browser. Folder
filters match it as a prefix ending at `/` or `\`, so `/دفتر/2026` does not take
in `/دفتر/2026-قديم`. `library.document` echoes it back as `path` when it looks
like one.

**`kind`** is `pdf` | `scan` | `image` | `word` | `excel` | `powerpoint` |
`html` | `text` | `markdown`. A word this build does not know is taken as no
answer (the file name's ending decides instead) rather than failing a run over
a folder. **`guessedKind`** is what the core settled on: a PDF whose pages carry
no text is a `scan`, which the interface reads with OCR and hands back as
`text` under the same key.

**What comes back from `library.add`.** `added` is false with a `skipped`
reason: `unchanged` (the key is in the index and neither the file's `modified`
time nor its size has changed), `password` (a protected PDF and no password, or
the wrong one), `unreadable` (the bytes are not a PDF the core can open),
`tooLarge` (past 256 MB), `indexFull` (the index is at its cap — see below).
`truncated` says the document was longer than the index takes and the rest of
it is not in there. A password is used to open the file and never written into
the index.

**How a search is ranked.** The query is read the way the find bar reads one —
tashkeel and tatweel dropped, alef, taa marbuta, yaa and the Arabic-Indic and
Persian digits unified, case folded — then matched whole word to whole word.
The query's last word also matches as a beginning (three letters or more, up to
32 words of the index), so results narrow as the person types. A query inside
quotation marks (`"…"`, `«…»`, `“…”`) asks for that phrase and nothing else.

A document's score is Okapi BM25 over the query's words (k₁ = 1.2, b = 0.75),
multiplied by how much of the query it holds and by what those words do
together:

```
score = Σᵢ idf(tᵢ)·tf(fᵢ, len) · coverage² · (1 + 2·ln(1+phrases) + ½·ln(1+lines))
```

* **A phrase beats the same words scattered**: `phrases` counts the places
  where the query's words stand together, in order, on one line.
* **More matches beat fewer**, with diminishing returns (that is `tf`).
* **A shorter document beats a longer one on the same count**: `tf` divides by
  the document's length against the average (b = 0.75).
* **Holding the whole query beats holding half of it**, by the square of the
  fraction held; a rarer word counts for more, because `idf` rises as fewer
  documents hold it.

Two documents that score the same are ordered by name, so the same question
gets the same answer twice. One search weighs at most 50 000 documents and
reads at most 4 000 000 places before it stops widening: a word every file
holds still answers.

Hits are lines. Within a document they are ordered by what each line does — the
phrase first, then more of the query's distinct words, then more often, then by
page and line. `page` counts from zero and `line` is which line of that page it
is, counting from zero. `spans` are byte ranges of `text` that answered, so the
interface marks the match over the person's own writing, marks and all.
`total` is how many hits were ranked, at most 5 000 (50 from any one document),
and `offset`/`limit` page through that ranking; `limit` is 50 when it is left
out, and 5 000 at most. `score` is the document's; every
hit of one document carries the same one.

A file that is a copy of another — the same report in two folders — is answered
under both names from one stored text.

**The document's own date** (`date`, `YYYY-MM-DD` Gregorian) is read from the
document's first three pages, never from the file's timestamp:

* `3/4/2026`, `03-04-2026`, `2026-04-03`, `٣/٤/٢٠٢٦`; `3 أبريل 2026`,
  `3 نيسان 2026`, `3 April 2026`, `April 3, 2026`; `3 رمضان 1447هـ`,
  `١٥ ذو الحجة ١٤٤٦`.
* A four-digit number first is read year-month-day. Otherwise the four-digit
  part is the year and, of the two left, the first is the day — unless that is
  impossible (`4/25/2026` can only be month-day). A two-digit year is 19xx from
  69 up, 20xx below it (POSIX).
* A date is Hijri when its month is a Hijri month, when هـ or AH follows it, or
  when its year is between 1300 and 1500 with nothing saying otherwise; it is
  then converted through Umm al-Qura (`warraq_pdf::forms::hijri`).
* Of the dates found, the best wins: **+4** for one right after a label
  (التاريخ، بتاريخ، صدر في، حرر في، Date, Dated, Issued), **+2** for the first
  page, **+2** for a month written out rather than numbered, **+1** for the top
  quarter of its page, **+1** for carrying هـ or م. Ties go to the date that
  comes first. A date that does not exist — 31 February, a Hijri day past the
  end of its month — is thrown away, not corrected, and a document with no date
  has none.

**Tags and rules.** `library.tag` puts tags on and takes them off by hand; a tag
taken off is remembered, so a rule never argues with its owner. A rule is a tag
and the words that call for it (each a word or a phrase), looking at the text,
the file name or both, and may be narrowed to some kinds. `library.rules` reads
them, replaces them, and with `apply` runs them over everything already
indexed. Rules live in the index and go nowhere else.

**What it holds, and its bounds.** The index keeps each document's text lines,
its words' places and what the host said about the file — never the file's
bytes. Documents whose text is identical share one copy of it, keyed by
SHA-256. The caps: 200 000 documents; 20 000 pages, 400 000 lines, 2 000 000
characters and 400 000 words per document; 20 000 characters per line;
4 000 000 distinct terms; 48 000 000 characters in the whole index (about
150 MB held), past which `library.add` answers `indexFull`; 64 tags on a
document and 200 rules; eight indexes open at once. Anything past a cap is cut
with `truncated` or skipped with a reason — never a failure that stops a run
over a folder.

**The index file.** `"WRQLIB"`, a version, then the texts, the terms, the
documents and the rules, little-endian with LEB128 varints and delta-coded runs,
ending in eight bytes of SHA-256 over the rest. `library.save` writes the live
records only, so saving is also what compacts an index that has forgotten
things. Reading one treats it as hostile input — every count checked against
the bytes that are left before anything is allocated, every string validated as
UTF-8, every reference checked against what was read — and refuses a damaged,
truncated or foreign file with `E_INDEX` instead of loading half of it.
(`packages/core/fuzz/fuzz_targets/library_index.rs`.)

**`modified` and `now`** are the host's own count of time, and the core never
reads a calendar out of either: `modified` is only ever compared with itself to
tell an unchanged file from a changed one, and `now` is only stored and given
back as `indexed`. So seconds or milliseconds both work, as long as one host
keeps to one of them — the desktop host's walk reports milliseconds since the
epoch (`packages/ui/src/core/host-tauri.ts`), and whichever the interface
passes is what `library.document` will answer with. The core has no clock of
its own in the browser, so without `now` a document's `indexed` is 0. A
document's own date is a different thing altogether, read from its text (above)
and always `YYYY-MM-DD`.

**`library.stats`'s `bytes`** is an estimate of what the index takes, counted
the way the file is written; `library.save` writes the real thing. On the
Arabic corpus the two are within a few per cent, and a test keeps them within
a quarter of each other.

**Text on a page** (`text.*`, on the open document). Places are in points from
the top-left of the page as shown (after its crop box and `/Rotate`), y down, as
`paragraphs` reports them. `para` is a paragraph's index there; the `para` of an
answer is its index in a fresh reading, and any change may renumber the others.
Words that are added, changed or moved are written after the page's own content
as one stretch, `/WarraqText <</Id n …>> BDC q … cm … Q EMC`, so they are still
one block when the file is opened again, here or elsewhere. Text inside a form
XObject is changed in a copy of the form made for that one place. A call that is
refused leaves the file exactly as it was, and every change of a page that was
not read whole (a damaged file) is refused with `E_EDIT`: the page is written
again from what was read of it. (`warraq-core/src/text.rs`,
`warraq-pdf/src/blocks.rs`; `warraq-core/tests/text_blocks.rs`.)

## Blanks on a scanned form (`forms.detect`)

A scanned page is one picture: no letters and no lines of its own. Where the
pictures on a page cover a quarter of it or more, `forms.detect` also looks at
the page as it is drawn and finds the places to write on in it: ruled lines,
dotted and dashed leaders, boxes, empty table cells, tick boxes and circles,
rows of letter boxes. A page with no such picture is read exactly as before,
and costs nothing more. A page with text of its own and a scanned part gets
both kinds.

**Asking.**

* `pages`: zero-based; empty or left out is every page. A page with a picture
  takes a fraction of a second, so a host asks for the page on screen first and
  then the others one by one, and can show how far it is. On a document that is
  already open, `document.call('forms.detect', args)` saves opening the file
  again for each page.
* `words`: what the host has read off a page with OCR, for a page that has no
  text of its own; the shape Scan & OCR writes with (`ocr.add_text_layer`):
  boxes in points from the page's top-left, in the page straightened by
  `angle` (degrees counter-clockwise the scan is turned; 0 when left out).
  They name the blanks and decide their kind. A page that has text over its
  picture (after Scan & OCR) needs none: its own text is used, and a given word
  is left out where the page already has text.
* `taken`: names not to give again: those of the pages asked before.
* `pictures: false`: only what the page draws, as before.

**The answer.** Every proposal says where it came from:

* `from`: `page` (letters and lines the page draws) or `picture`.
* `source`: the shape it was found from: `underscores`, `dots` (dotted or
  dashed leaders), `line`, `box`, `cell`, `glyph` (a typed ☐), and in a picture
  also `circle`, `comb` (a row of letter boxes) and `date` (the two slashes of
  a date with nothing round them).
* `named`: false when no words were found to name it after. Its `name` is then
  a number in reading order (`حقل 3`, `Field 3`, `خيار 2`, `Option 2`), and its
  `tooltip` is empty. The language of the numbers, and `rtl`, come from the
  page's words, or without any from the side its labels stand on: the right of
  their blanks in Arabic, the left in English.
* `comb`: how many letter boxes a row of them has; `null` for anything else.
  One row is one proposal, and `forms.create` makes it one field when `comb` is
  passed back.
* `rect`: `[x0, top, x1, bottom]` in points on the page as shown, always along
  the page's own sides, also when the scan is turned.
* the page's `picture`: `null` when there was none to look into; else `angle`,
  how far the scan is turned (degrees counter-clockwise, as Scan & OCR counts
  it), and `words`, whose words named the blanks: `page` (its own text),
  `given` (`words`), or `none`: then reading the page and asking again with
  `words` gives the same places, with names. Where there is a blank is always
  judged by the ink, never by the words.

```jsonc
// forms.detect {"pages": [0]} on a scan with no text
{ "pages": [{ "index": 0, "width": 595, "height": 842,
  "picture": { "angle": 0.7, "words": "none" },
  "fields": [
    { "kind": "text", "name": "حقل 1", "named": false, "tooltip": "", "rect": [90, 151, 420, 169],
      "rtl": true, "pattern": null, "source": "line", "from": "picture", "comb": null },
    { "kind": "checkbox", "name": "خيار 1", "named": false, "tooltip": "", "rect": [402, 210, 414, 222],
      "rtl": true, "pattern": null, "source": "box", "from": "picture", "comb": null } ] }] }

// the same, with "words": [{"index": 0, "angle": 0.7, "words": [{"text": "الاسم:", "bbox": [428, 153, 470, 169]}, …]}]
//   → "name": "الاسم", "named": true, "tooltip": "الاسم:", the same "rect"
```

A page whose picture cannot be drawn (too large, damaged) answers as a page
with none (`picture: null`), never with an error.

Signing never reaches the network: the core builds a request and takes the answer; the desktop host sends it (`net_exchange`), and signs on a smart card through `pkcs11_certificates` / `pkcs11_sign`, which call `tools::signatures::sign_with` with a card-backed `warraq_sign::keys::Signer`.

Errors add `E_ARGS` (arguments that do not parse), `E_UNKNOWN_OP`,
`E_INDEX` (a Library index that cannot be read), and for the text of a page
`E_OWN_FONT` (its own font cannot draw the words: call again with a font),
`E_PICTURE` (the words are part of a picture) and `E_EDIT` (it cannot be done,
in words for a log).

Rules: every method is synchronous and pure; the host puts the module in a
Web Worker (extension: offscreen document). Errors are `Error` objects with an
English message and a stable `code` prefix (`E_PARSE`, `E_PASSWORD`, `E_RENDER`).
Never pass file paths: hosts read bytes and hand them over.
