# hayro-jpeg2000 0.3.5, patched for ZOOD PDF

Upstream: https://github.com/LaurenzV/hayro (Apache-2.0 OR MIT, unchanged licence;
see LICENSE-APACHE and LICENSE-MIT; the colour profiles in `assets/` keep their
own, `assets/LICENSE.txt`). Used through `[patch.crates-io]` in
`packages/core/Cargo.toml`. In WebAssembly a panic ends the engine for the whole
document, so what is read from a file may not cause one (2027-01-01):

1. **Tiles that lie outside the picture.** `store` (`src/j2c/decode.rs`) took the
   place of each tile from the file and wrote there unasked. One wrong byte in
   the header was enough; about one damaged scan in 800 ended the program. What
   does not land on the picture is left out now. Sound files read the same.
2. **A picture wanted no points wide.** The size asked for was divided by
   (`src/j2c/codestream.rs`). hayro-interpret no longer asks for nothing
   (its patch 13); this keeps it so.

Tests: `packages/core/warraq-core/tests/turned_pictures.rs`.
