#!/bin/bash
# The installed app on a fresh Mac, used only as a person can: nothing reaches
# into it here. Each part writes one line, and a part that fails does not stop
# the ones after it. Ends with an error when any of them failed.
#   plain-mac.sh <tested tree> [<the version that must be shown>]
set -u
tested="$1"; want="${2:-}"
here="$(cd "$(dirname "$0")" && pwd)"
out="$RUNNER_TEMP/plain"; mkdir -p "$out"
binary="$ZOOD_APP/Contents/MacOS/warraq-desktop"
lines=()
fresh() {
  pkill -x warraq-desktop; sleep 3
  rm -rf "$HOME/Library/Application Support/app.warraq.desktop" "$HOME/Library/WebKit/app.warraq.desktop" "$HOME/Library/Caches/app.warraq.desktop"
}
part() { # part <name> <command ...>
  local name="$1"; shift
  echo "::group::$name"
  if "$@"; then lines+=("ok      $name"); else lines+=("FAILED  $name"); fi
  echo "::endgroup::"; echo "${lines[${#lines[@]}-1]}"
}
version() {
  local shown; shown="$(defaults read "$ZOOD_APP/Contents/Info" CFBundleShortVersionString)"
  echo "the app says $shown"
  [ -z "$want" ] || [ "$shown" = "$want" ]
}
# The seal Apple's system checks before it opens the app at all.
sealed() { codesign --verify --deep --strict --verbose=2 "$ZOOD_APP"; }
stays() {
  "$binary" > "$out/stays.log" 2>&1 & local pid=$!
  sleep 45
  if ! kill -0 "$pid" 2>/dev/null; then echo "it quit by itself"; tail -20 "$out/stays.log"; return 1; fi
}
part 'the version' version
part 'its seal is whole' sealed
part 'it stays open for 45 seconds' stays
fresh
part 'PDFs opened from Finder, and a save' bash "$tested/scripts/ci/open-check.sh" "$ZOOD_APP" "$tested/tests/fixtures/layers/layers.pdf" "$out/open"
fresh
part 'it comes back where it was left' node "$here/reopen/mac.mjs" --app "$ZOOD_APP" --pdfs "$RUNNER_TEMP/reopen-pdfs" --out "$out/reopen"
fresh
echo; printf '%s\n' "${lines[@]}"
{ echo; echo "Mac, as a person:"; echo; printf -- '- %s\n' "${lines[@]}"; } >> "$GITHUB_STEP_SUMMARY"
case "${lines[*]}" in *FAILED*) exit 1 ;; esac
