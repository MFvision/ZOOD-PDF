"""Asks other programs' readers what the PDFs ZOOD wrote say.

    WARRAQ_READERS_OUT=/tmp/readers cargo test --manifest-path packages/core/Cargo.toml \\
      -p warraq-core --test other_readers
    python3 tests/readers/score.py /tmp/readers

Each x.pdf has its words beside it in x.txt. A word counts as read when the
reader gives it whole and in the right order. Poppler (pdftotext) and
pypdfium2, pypdf, pdfminer.six are used where they are installed; nothing in
CI needs them (packages/core/warraq-core/tests/other_readers.rs is the gate).
pdfminer never turns right-to-left words round, so its words are compared
turned round.
"""
import collections
import pathlib
import re
import subprocess
import sys
import unicodedata


def plain(text):
    text = unicodedata.normalize("NFC", text)
    return re.sub("[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]", "", text)


def poppler(path):
    return subprocess.run(["pdftotext", path, "-"], capture_output=True, text=True, check=True).stdout


def poppler_raw(path):
    return subprocess.run(["pdftotext", "-raw", path, "-"], capture_output=True, text=True, check=True).stdout


def pdfium(path):
    import pypdfium2

    return "\n".join(p.get_textpage().get_text_range() for p in pypdfium2.PdfDocument(path))


def pypdf(path):
    import pypdf

    return "\n".join(p.extract_text() for p in pypdf.PdfReader(path).pages)


def pdfminer(path):
    from pdfminer.high_level import extract_text

    return " ".join(w[::-1] for w in extract_text(path).split())


totals = collections.defaultdict(lambda: [0, 0])
misses = collections.defaultdict(list)
for pdf in sorted(pathlib.Path(sys.argv[1]).glob("*.pdf")):
    words = plain(pdf.with_suffix(".txt").read_text("utf-8")).split()
    place = pdf.stem.split("-")[0]
    for reader in (poppler, poppler_raw, pdfium, pypdf, pdfminer):
        try:
            said = plain(reader(str(pdf))).split()
        except (ImportError, FileNotFoundError):
            continue
        missed = [w for w in words if w not in said]
        totals[place, reader.__name__][0] += len(words) - len(missed)
        totals[place, reader.__name__][1] += len(words)
        if missed:
            misses[reader.__name__].append((pdf.stem, missed))
for (place, reader), (read, asked) in sorted(totals.items()):
    print(f"{place:10} {reader:12} {read} of {asked}")
if "-v" in sys.argv:
    for reader, files in misses.items():
        for name, words in files:
            print(reader, name, " ".join(words))
