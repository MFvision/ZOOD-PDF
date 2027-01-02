#!/usr/bin/env python3
"""Fails when the iPhone and iPad app may wait for iCloud or OneDrive with the screen.

    python3 scripts/ios/check-waits.py               # the source; needs no Mac
    python3 scripts/ios/check-waits.py --root DIR    # another tree's

A file in iCloud Drive or OneDrive may have to be fetched when it is read, and
so may a folder when it is listed or looked for. On the main thread the whole
app stands still until it came, and iOS may end it. Five such places were
mended one at a time, and on 2027-01-02 eleven more were found by reading
(rows P73 to P79).

So every line that reads, lists or finds a file is named here with the reason
it may. A file the person picked, one of the chosen folder or of Recents is
read with `ChosenFolder.bytes(of:)`, or opened with `DocumentModel.reading`.
A new line: use those; or, when it is a file of the app's own, or is already
away from the main thread, add it below and say which.
"""
import argparse
import pathlib
import re
import sys

WAITS = re.compile(r"Data\(contentsOf:|NSFileCoordinator\(|\.resolveURL\(\)|resolvingBookmarkData:"
                   r"|ChosenFolder\.current\(\)|LibraryListing\.(files|chosenFolder|folderFiles)\(|PDFDocument\(url:|contentsOfFile:")

OWN = "a file of the app's own, always on the device"
BUNDLE = "a file inside the app"
AWAY = "away from the main thread"

# File, then how many of its lines may, and why.
MAY = {
    "PDFEditor/Annotate/AnnotationEditor.swift": (2, BUNDLE),
    "PDFEditor/Annotate/SignatureStore.swift": (1, OWN),
    "PDFEditor/Batch/QuickTools.swift": (2, OWN + ": what a tool just made"),
    "PDFEditor/Cloud/CloudCenter.swift": (4, OWN + ": the copy a drive's file is worked on in"),
    "PDFEditor/Compare/CompareModel.swift": (1, AWAY),
    "PDFEditor/Compare/CompareView.swift": (1, "only with no Library on the screen: a window of its own"),
    "PDFEditor/Document/DocumentModel.swift": (4, AWAY + ": `reading` and `save`; `init(url:)` is for the app's own"),
    "PDFEditor/Document/DocumentWindow.swift": (3, AWAY),
    "PDFEditor/Edit/EditModel.swift": (1, BUNDLE),
    "PDFEditor/Export/OfficeFonts.swift": (1, BUNDLE),
    "PDFEditor/Intents/AppIntents.swift": (2, AWAY),
    "PDFEditor/Library/LibraryFiles.swift": (1, OWN),
    "PDFEditor/Library/LibraryIndex.swift": (1, OWN),
    "PDFEditor/Library/LibraryIndexer.swift": (5, AWAY + ", or the list of keys, of the app's own"),
    "PDFEditor/Library/LibraryModel.swift": (12, "the app's own (`pathElsewhere`, `chosen: nil`), one just saved, or " + AWAY),
    "PDFEditor/Library/LibraryShell.swift": (1, OWN + ": sent from the computer"),
    "PDFEditor/Library/LibrarySources.swift": (3, "what the others are to use"),
    "PDFEditor/Library/OtherFiles.swift": (1, AWAY),
    "PDFEditor/Library/SortWithZood.swift": (3, OWN + ": My documents only"),
    "PDFEditor/Remote/RemoteView.swift": (1, OWN + ": a copy made to be sent"),
    "PDFEditor/Scan/ScanSession.swift": (1, BUNDLE),
    "Shared/AppRoute.swift": (1, OWN),
    "Shared/Arrivals.swift": (1, OWN),
    "Shared/RecentsStore.swift": (4, OWN + ", or " + AWAY + ": `sameFile`"),
    "Shared/SearchesStore.swift": (1, OWN),
    "Shared/ShareIntake.swift": (1, AWAY),
    "Shared/StarredStore.swift": (1, OWN),
    "Shared/WidgetTimelines.swift": (1, "the widgets, which have no screen to hold"),
}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=pathlib.Path(__file__).resolve().parents[2])
    app = pathlib.Path(parser.parse_args().root) / "apps/ios"
    wrong, seen = [], 0
    for folder in ("PDFEditor", "Shared"):
        for file in sorted((app / folder).rglob("*.swift")):
            name = file.relative_to(app).as_posix()
            lines = [(at, line.strip()) for at, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1)
                     if WAITS.search(line) and not line.strip().startswith("//")]
            seen += len(lines)
            may, why = MAY.get(name, (0, "none so far"))
            if len(lines) > may:
                wrong.append(f"{name}: {len(lines)} lines read, list or find a file, and {may} may ({why}):")
                wrong += [f"    {at}: {line}" for at, line in lines]
            elif len(lines) < may:
                wrong.append(f"{name}: only {len(lines)} such lines are left of {may}: lower its number in scripts/ios/check-waits.py.")
    if not seen:
        wrong.append(f"no Swift source was found under {app}: nothing was checked")
    if wrong:
        print("\n".join(wrong))
        print("\nA file of iCloud or OneDrive read here would hold the screen still. Read it with ChosenFolder.bytes(of:),"
              "\nor say in scripts/ios/check-waits.py why this line may.")
        return 1
    print(f"{seen} lines read, list or find a file, each known not to wait with the screen.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
