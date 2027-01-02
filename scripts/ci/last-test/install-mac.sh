#!/bin/bash
# Gets the Mac app of the build that is tested, writes down its checksum, and
# puts it where a person's drag from the disk image does.
#   RUN or VERSION in the environment: a CI run's number, or a pre-release.
set -euo pipefail
into="$RUNNER_TEMP/installers"; mkdir -p "$into"
if [ -n "${VERSION:-}" ]; then
  gh release download "desktop-v$VERSION" --repo "$GITHUB_REPOSITORY" --pattern '*.dmg' --dir "$into"
else
  gh run download "$RUN" --repo "$GITHUB_REPOSITORY" --name warraq-desktop-macos-latest --dir "$into"
fi
find "$into" -maxdepth 4 | head -30
dmg="$(find "$into" -name '*.dmg' | head -n 1)"
[ -n "$dmg" ] || { echo "no disk image in it"; exit 1; }
echo "disk image: $(basename "$dmg"), $(stat -f %z "$dmg") bytes, sha256 $(shasum -a 256 "$dmg" | cut -d' ' -f1)" | tee -a "$GITHUB_STEP_SUMMARY"
mkdir -p "$RUNNER_TEMP/sums"
echo "mac|$(basename "$dmg")|$(shasum -a 256 "$dmg" | cut -d' ' -f1)" > "$RUNNER_TEMP/sums/mac-$GITHUB_JOB.sum"
hdiutil attach -nobrowse -readonly -mountpoint "$RUNNER_TEMP/zood" "$dmg" >/dev/null
app="$(ls -d "$RUNNER_TEMP"/zood/*.app | head -n 1)"
rm -rf "/Applications/$(basename "$app")"; cp -R "$app" /Applications/
hdiutil detach "$RUNNER_TEMP/zood" >/dev/null
app="/Applications/$(basename "$app")"
echo "installed: $app, version $(defaults read "$app/Contents/Info" CFBundleShortVersionString)" | tee -a "$GITHUB_STEP_SUMMARY"
codesign -dv "$app" 2>&1 | grep -E 'Authority|Signature|TeamIdentifier' || true
echo "ZOOD_APP=$app" >> "$GITHUB_ENV"
