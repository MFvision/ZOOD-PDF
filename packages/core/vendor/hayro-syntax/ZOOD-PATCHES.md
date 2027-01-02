# hayro-syntax 0.7.2, patched for ZOOD PDF

Upstream: https://github.com/LaurenzV/hayro (Apache-2.0 OR MIT, unchanged licence;
see LICENSE-APACHE and LICENSE-MIT). Used through `[patch.crates-io]` in
`packages/core/Cargo.toml`. Every PDF is hostile input, and two things in 0.7.2
let a small file end the engine (in WebAssembly a stack overflow or a failed
allocation is a trap, not an error):

1. **Nesting limit.** `Skippable::skip` recursed once per `[` or `<<`, so an
   object or a content stream nested 100 000 deep overflowed the stack. Backported
   from 0.8.0: `skip_with_depth` and `MAX_OBJECT_NESTING_DEPTH = 64`
   (`src/reader.rs`, `src/object/{mod,array,dict,ref}.rs`).
2. **Decoded size cap.** Flate, LZW and RunLength decoded without bound, so a
   1 MiB stream inflated to 1 GiB. Each now stops at `MAX_DECODED_LEN`
   (128 MiB, `src/filter/mod.rs`) and fails the stream instead
   (`src/filter/{lzw_flate,run_length}.rs`).
3. **Picture size cap.** hayro-interpret pads a short picture to the size its
   dictionary claims, so `/Width 4294967295` asked for 12 GB. `Stream::decoded_image`
   now refuses a picture past `MAX_IMAGE_PIXELS` (2^27, `src/object/stream.rs`).
4. **Whole or real.** `Number::is_integer` (`src/object/number.rs`): an
   annotation's flags past 31 bits are read by PDFium one way when they are
   written as a whole number and another when they are a real (2026-12-31).
5. **A reference to a reference says nothing.** `is_reference`
   (`src/object/indirect.rs`, and `src/xref.rs` for packed objects): an object
   that is only `18 0 R` was read as the number 18. A box whose flags stood
   behind two references was hidden by the number of an object (2027-01-01).
6. **A dictionary is not the next object's stream.** `parse_fallback`
   (`src/object/stream.rs`) looked for the word `stream` in all the rest of the
   file, so a plain dictionary was a stream wherever one came after it, and a
   ticked box whose pictures are listed in an object of their own was drawn
   without its tick. It looks no further than `endobj` now (2027-01-01).
7. **A box's pictures through two references.** `Dict::get_through_two`
   (`src/object/dict.rs`), for an annotation's `/AP` alone: PDFium draws such a
   box, and its paper lacked the tick (2027-01-01).
8. **A stream with a wrong length ends at the first word that ends one.**
   `first_end` (`src/object/stream.rs`): `endstream` or `endobj`, where PDFium
   ends it. It went on past an `endobj`, and the page's text said more than the
   page showed (2027-01-01).

Tests: `packages/core/warraq-core/tests/hostile.rs`, and `drawn_states.rs`
beside it for 4 to 7. 8: `damaged_pages.rs`, and in
`stream.rs` itself.
