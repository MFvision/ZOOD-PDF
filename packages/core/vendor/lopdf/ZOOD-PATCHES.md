# lopdf 0.45.0, patched for ZOOD PDF

Upstream: https://github.com/J-F-Liu/lopdf (MIT, unchanged licence; see LICENSE).
Used through `[patch.crates-io]` in `packages/core/Cargo.toml`, in
`packages/core/fuzz/Cargo.toml` and in `apps/desktop/src-tauri/Cargo.toml`. Every
PDF is hostile input, and 0.45.0 reads what a place in the index leads to as often
as it is asked, however long it is: a file of two megabytes took a minute to open
(bug list, L41 and L48). A file that is not made for it never meets these limits. In
`src/reader.rs` unless it says otherwise, each marked `ZOOD`:

1. **A header near its place.** `MAX_OBJECT_HEADER` (256 bytes): a place whose
   `12 0 obj` does not end within it leads to no object. A million places in one
   run of blanks were each read to the run's end.
2. **One object read once.** `entries_to_read`: of the places that lead to the same
   header, one is read. The object is kept by the number it says itself, so the
   others gave the same again.
3. **A stream's length read once.** `length_at`: an object that streams name as
   their `/Length` is read once for all of them, and so is the object stream it is
   kept in.
4. **Streams that share their bytes.** `MAX_OVERLAP`: once the streams read hold
   twice the file's size, no more objects are read.
5. **Remarks.** `MAX_COMMENTS` (`src/parser/mod.rs`): remarks are passed over for 16
   times the file's size while it is loaded. Objects can each start in the remark
   of the one before.
6. **A file with no index.** `scan_object_markers` looks for an `endstream` no more
   once none is left, and `payload_end_by_length` looks back no further than
   `MAX_HINT` for a stream's dictionary (L48).
7. **A stream with a wrong length.** `recover_stream_length` (`src/parser/mod.rs`)
   gives up when `endstream` or `endobj` stands as a word before the end it found:
   PDFium ends the data there, and so does `mend.rs`, which reads what is given up.
   What it does recover says where it starts, so that `mend.rs` can give back a last
   byte that was taken for a line end (L125).
8. **Long streams packed at the usual level.** `Stream::compress`
   (`src/object.rs`): past 1 MiB (`MAX_BEST`) at flate's usual level, not its
   best. 20 MB of a page's drawing took 16 s to pack in place of one, each time
   a word beside it was put right. The three files measured came out the
   same size, 0.2% and 0.9% larger (L85).

Two of the limits are counted for one thread, so the `rayon` feature stays off.

What is left out by 1, 4 or 5 is looked for again by `warraq-pdf/src/mend.rs`, which
goes through the file once.

Left out of this copy: the examples, tests and benches, and the test dependencies.

Tests: `packages/core/warraq-core/tests/hostile.rs` ("50 000 places ...",
"20 000 streams ...").
