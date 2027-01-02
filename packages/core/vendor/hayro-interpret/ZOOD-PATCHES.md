# hayro-interpret 0.7.0, patched for ZOOD PDF

Upstream: https://github.com/LaurenzV/hayro (Apache-2.0 OR MIT, unchanged licence;
see LICENSE-APACHE and LICENSE-MIT; the Foxit fonts in `assets/` keep their own
licence, `assets/LICENSE_FOXIT`). Used through `[patch.crates-io]` in
`packages/core/Cargo.toml`. None of these is in upstream 0.8.0.

1. **Work budget.** The nesting depth (50) alone does not bound the work: a form
   XObject that draws itself twice ran 2^50 times, so one page never finished.
   `interpret` now counts the content streams one top-level interpretation runs,
   nested ones included, and stops at `MAX_INTERPRETATIONS` (10 000,
   `src/interpret/mod.rs`). It also stops content streams nested more than
   `MAX_ACTIVE` (24) deep, whatever nests them: a Type3 glyph that shows text in
   its own font recursed past every check until the stack overflowed.
2. **Forms that draw themselves.** `draw_form_xobject` (`src/x_object.rs`)
   refuses a form XObject that is already being drawn on this thread: a loop
   of forms is never a picture, and was run until the limits above.
3. **CID width ranges.** `read_widths` and `read_widths2` (`src/font/cid.rs`)
   filled a map entry for every code of a `/W` range, so `0 4294967295 500`
   asked for gigabytes. A range now ends at CID 65 535, and one font's ranges
   fill 2^18 codes at most.
4. **Annotations on their own.** `interpret_page` draws the page's annotations
   through a new public `interpret_annotations` (`src/interpret/mod.rs`), so a
   reader can take the page's content first and its annotations after, and
   know where one ends: a filled form field's value is drawn by the field, and
   Edit text read it as page text (2026-12-21). Drawing is unchanged.
5. **Soft masks without a colour space.** `SoftMask::new` (`src/soft_mask.rs`)
   dropped a mask whose group has no `/CS`, which is optional and which Chrome
   leaves out: gradient headings were solid bars and fades did not fade
   (2026-12-31). Two masks made from one group are also told apart now.
6. **Ticks and chosen radio buttons.** `interpret_annotations` drew an
   appearance only when `/AP /N` is one stream. A check box or radio button has
   one for each state, named by `/AS`: `shown_appearance` picks it, so a ticked
   box is ticked in exported pictures too (2026-12-31).
7. **Boxes kept off the screen.** `interpret_annotations` skipped an annotation
   flagged Hidden (2) and drew one flagged NoView (32), which no other reader
   shows. Both are skipped now (2026-12-31). Paper is not touched by
   it: printing by pages asks `pages.for_paper` first. `annotation_flags` reads
   the flags as PDFium does, negative numbers and numbers past 32 bits too.
8. **Every font says its name.** `OutlineGlyph::postscript_name`
   (`src/font/mod.rs`, `outline.rs`, `type1.rs`): only fonts whose program
   could be handed out had theirs, so words set in a Type 1 or a standard face
   could not be told from the ones beside them (2026-12-31). Drawing is
   unchanged.
9. **Which operator drew a glyph.** A device is told when an operator that
   shows text begins, and where the pen stands (`Device::begin_show_text`,
   `src/device.rs`; empty unless a device wants it). Edit takes a paragraph's
   words up by the operators that drew them. Told by where they start, a line
   set close under another took that one along, and one that began with spaces
   left its words behind (2026-12-31). Drawing is unchanged.
10. **A form as large as the page is not cut to its box.** `W n` already left out
   a cut to a rectangle that covers all there is to draw on; the box of a form
   (`draw_form_xobject`) was always cut to, at the cost of all the page's pixels
   for each form. `Context::covers_bbox` asks for both. A page of eight thousand
   such forms, one inside the other, takes 0.13 s in place of 2.0 at two pixels
   to a point, which is how Edit looks at a page (2026-12-31). Drawing is
   unchanged: 222 pictures of the 49 corpus files are the same, pixel for pixel.
11. **How wide a letter is that the page draws itself.**
   `Type3Glyph::advance_width` (`src/font/mod.rs`) gives what the font's
   `/Widths` say. The reader had guessed it from the ink, which is narrower
   than that for a "1" and nothing for a space, so a space that a browser left
   out could not be told from the white beside a letter (2027-01-01). Drawing
   is unchanged.
12. **A letter that the page draws itself says its font.**
   `Type3Glyph::postscript_name`, `font_weight`, `glyph_id` and
   `font_cache_key` (`src/font/mod.rs`, `src/font/type3.rs`) give what an
   outline letter's already did, the name and the weight from the font or its
   descriptor. Chrome prints every variable font this way, and Edit could not
   tell a heading from the cell under it by their size, weight or colour
   (2027-01-01). `font_object` is the object its font is in: LibreOffice draws
   every weight of a variable font in a font of its own, and calls them all by
   one name (row L167). Drawing is unchanged.
13. **A `Q` too many does nothing.** A content stream whose `Q` had no `q` of its
   own took back what the stream had set at its start, its transform among it
   (`interpret_inner`, `src/interpret/mod.rs`). PDFium and ZOOD's own walks
   over a page pass over it, so Find placed a word where the page does not show
   it, and its redaction cut nothing (2027-01-01). Pages that balance their `q`
   and `Q` are drawn as before.
14. **How large a picture is drawn.** hayro asks for a picture in the size from
   the page's corner to the picture's corners, which on a page turned by a
   quarter is nothing: the JPEG 2000 reader divided by it and ended the engine
   (bug L98), and a picture cut by the page's corner was read blurred.
   `draw_image_xobject` (`src/x_object.rs`) works out the size it is drawn in,
   and no less than that is asked for (2027-01-01).
15. **A page begins afresh.** `begin_page` (`src/interpret/mod.rs`): the counts of
   1 and the forms of 2 are kept for the thread, and in WebAssembly a crash
   unwinds nothing, so after one crash later pages lost forms and then came out
   blank, in every file (bug L99, 2027-01-01).
16. **What a box shows can be asked.** `annotation_flags` and `shown_appearance`
   of 6 and 7 are public: `warraq-render/src/fields.rs` asks which boxes of a
   form PDFium would leave unpainted (2027-01-01). Drawing is unchanged.
17. **Which text object a glyph is drawn in.** A device is told when one begins
   (`Device::begin_text_object`, `src/device.rs`; empty unless a device wants
   it). A browser draws text that runs one way in an object of its own, so
   "050 555 0134" drawn whole in one was set from the left, and was read from its
   other end in an Arabic page (2027-01-01). Drawing is unchanged.
18. **A named graphics state is read once.** `gs` read the state's dictionary
   from the file each time, its dash, its transfer functions and every name of
   its `/BM` with it: a page of twenty thousand letters, each under a state that
   lists a hundred thousand ways to mix colours, took minutes. `NamedState`
   (`src/interpret/state.rs`) keeps what was read in the `InterpreterCache`
   (2027-01-01). Its soft mask's dictionary (`MaskSaid`, `src/soft_mask.rs`)
   the font a `Tf` names (`named_font`) and the colour space of a `cs`
   (`Context::get_color_space`) are read once too: all were read, and the
   mask's form unpacked, again for every letter. Drawing is unchanged.
19. **A function in PostScript has an end.** `parse_procedure`
   (`src/function/type4.rs`): at most 10 000 operators, 32 procedures deep. One
   is worked out for every colour painted, and one nested deep enough ended the
   engine by its stack (2027-01-01).
20. **How many points a picture unpacks.** `Image::points` (`src/types.rs`,
   `src/x_object.rs`): its own and its mask's, from their dictionaries, so that
   the work of a page is known before it is drawn (bug L85, 2027-01-01). A JPEG
   is counted by what it says it is, and one in grey for 0.4 of one in colour
   (2027-01-02).

Tests: `packages/core/warraq-core/tests/hostile.rs`, `soft_masks.rs` for 5, and
`drawn_states.rs` beside them for 6 and 7, `redact_whole_words.rs` and
`turned_pages.rs` for 11, `redaction_boxes.rs` for 13, `turned_pictures.rs` for 14, and
`a_page_that_never_finished_takes_nothing_from_the_next` in `warraq-render` for 15.
