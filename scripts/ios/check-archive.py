#!/usr/bin/env python3
"""Refuses an iPhone archive that lacks what only the build's environment gives.

    python3 scripts/ios/check-archive.py path/to/PDFEditor.xcarchive

Google Drive's sign-in needs WARRAQ_GOOGLE_CLIENT_SECRET when the app is built.
Without it the build works and passes its tests, and people read "Not in this
build yet." under Google Drive (seen in GitHub's test build, 2026-12-31). So
the archive itself is read, after it is made and before it is uploaded. The
value is never printed.
"""
import plistlib
import sys
from pathlib import Path

NEEDED = {"ZOODGoogleClientSecret": ("Google Drive", "WARRAQ_GOOGLE_CLIENT_SECRET")}


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    apps = sorted(Path(sys.argv[1]).glob("Products/Applications/*.app/Info.plist"))
    if len(apps) != 1:
        print(f"check-archive: expected one app in {sys.argv[1]}, found {len(apps)}", file=sys.stderr)
        return 1
    with apps[0].open("rb") as file:
        info = plistlib.load(file)
    missing = False
    for key, (what, variable) in NEEDED.items():
        value = str(info.get(key) or "").strip()
        # An unexpanded "$(…)" is no value either (CloudAuth.swift reads it the same way).
        if not value or value.startswith("$("):
            print(f"check-archive: this build has no {what}. Set {variable} and archive again.", file=sys.stderr)
            missing = True
    if not missing:
        print("check-archive: Google Drive's sign-in is in the build")
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main())
