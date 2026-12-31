#!/bin/bash
# Opens PDFs in the built Mac app the way Finder does for a person, on a real
# Mac (CI), and fails if any of them does not end up open in front. A PDF
# double-clicked in Finder, or sent with "Open With", never reached the app:
# macOS names such a file in an event, not in the arguments, and nothing
# listened (docs/testing/regressions.md, entry 3).
#
#   0. the bundle says it opens PDFs (CFBundleDocumentTypes), and Launch
#      Services is told about this copy;
#   1. the app closed, `open -a <app> file.pdf`: the file is the tab in front;
#   2. another PDF with the app already running;
#   3. three PDFs at once;
#   4. the app started in the background (no window), then a PDF;
#   5. a PDF with an Arabic name;
#   6. open, change, save, read back and open again, by the app's own check
#      (WARRAQ_SELFCHECK=open-save, packages/ui/src/state/openSaveCheck.ts).
#
# What the app did is read from its debug log (WARRAQ_DEBUG with
# WARRAQ_DEBUG_LOG, core_bridge::debug_log). `open` starts the app through
# Launch Services, which does not pass this shell's environment on, so the
# three names are set for the login session with `launchctl setenv` (and taken
# away again at the end) as well as given to `open --env`.
# The log and a screenshot of every step go to the output folder. Any failed
# step fails the script, and the job.
#
#   open-check.sh [--dry-run] <ZOOD PDF.app> <sample.pdf> <output folder>
set -u

dry=0
if [ "${1:-}" = "--dry-run" ]; then dry=1; shift; fi
if [ $# -ne 3 ]; then
  echo "usage: $0 [--dry-run] <app bundle> <sample.pdf> <output folder>" >&2
  exit 2
fi
app="$1"; sample="$2"; out="$3"

if [ "$dry" = 1 ]; then
  echo "dry run: would open copies of '$sample' in '$app':"
  echo "  0 document types  1 cold  2 warm  3 three at once  4 background then a file"
  echo "  5 Arabic name  6 open-save self-check"
  echo "  logs and screenshots to '$out'"
  exit 0
fi

mkdir -p "$out"
out="$(cd "$out" && pwd)"
app="$(cd "$app" && pwd)"
plist="$app/Contents/Info.plist"
debug="$out/debug.log"
rm -f "$debug"
folder="$(mktemp -d "${TMPDIR:-/tmp}/zood-open-check.XXXXXX")"
failures=0

check() { # check <exit status of the test> <what>
  if [ "$1" -eq 0 ]; then echo "ok: $2"; else echo "FAILED: $2"; echo "FAILED: $2" >> "$out/result.txt"; failures=$((failures + 1)); fi
}
shot() { screencapture -x "$out/$1.png" 2>/dev/null || echo "no screenshot for $1"; }
mark() { if [ -f "$debug" ]; then wc -c < "$debug" | tr -d ' '; else echo 0; fi; }
# said <from byte> <plain text>: did the log say this since then?
# Names are compared as a person reads them, not byte by byte. macOS hands a
# file's name over with its marks apart ("إ" as "ا" and a hamza of its own,
# U+0655), so the app's log spells it that way, and a search for the name as it
# is typed here failed a correct app on this check's first real run
# (2026-12-31). Both are composed first (NFC), which leaves plain text alone.
said() {
  [ -f "$debug" ] || return 1
  tail -c "+$(($1 + 1))" "$debug" | python3 -c '
import sys, unicodedata
composed = lambda text: unicodedata.normalize("NFC", text)
log = sys.stdin.buffer.read().decode("utf-8", "replace")
sys.exit(0 if composed(sys.argv[1]) in composed(log) else 1)' "$2"
}
# wait_said <seconds> <from byte> <plain text>
wait_said() {
  local tries=$(($1 * 2))
  while [ "$tries" -gt 0 ]; do
    if said "$2" "$3"; then return 0; fi
    sleep 0.5; tries=$((tries - 1))
  done
  return 1
}
in_front() { echo "ui: outside: $1 opened in front"; }
# The copies of this bundle that run (never another install's).
pids() { pgrep -f "^$app/Contents/MacOS/" || true; }
running() { [ -n "$(pids)" ]; }
stop_app() {
  local pid
  for pid in $(pids); do kill "$pid" 2>/dev/null; done
  local tries=20
  while running && [ "$tries" -gt 0 ]; do sleep 0.5; tries=$((tries - 1)); done
  for pid in $(pids); do kill -9 "$pid" 2>/dev/null; done
  sleep 1
}
copy_sample() { cp "$sample" "$folder/$1"; echo "$folder/$1"; }
# The environment the app is started with: for Launch Services, and for `open`.
set_env() { launchctl setenv "$1" "$2" 2>/dev/null || true; }
unset_env() { launchctl unsetenv "$1" 2>/dev/null || true; }
finish() {
  stop_app
  unset_env WARRAQ_DEBUG; unset_env WARRAQ_DEBUG_LOG; unset_env WARRAQ_SELFCHECK
  ls -laR "$folder" > "$out/folder.txt" 2>&1
  cp "$HOME/Library/Application Support/app.warraq.desktop/ring.log" "$out/ring.log" 2>/dev/null || true
}
trap finish EXIT
selfcheck=""
open_in_app() { # open_in_app [open's own options…] -- files…
  local options=()
  while [ "$1" != "--" ]; do options+=("$1"); shift; done
  shift
  local env=(--env WARRAQ_DEBUG=1 --env "WARRAQ_DEBUG_LOG=$debug")
  if [ -n "$selfcheck" ]; then env+=(--env "WARRAQ_SELFCHECK=$selfcheck"); fi
  open "${env[@]}" ${options[@]+"${options[@]}"} -a "$app" "$@"
}

: > "$out/result.txt"
set_env WARRAQ_DEBUG 1
set_env WARRAQ_DEBUG_LOG "$debug"
unset_env WARRAQ_SELFCHECK

# 0. The bundle opens PDFs, and the system knows this copy.
types="$(plutil -extract CFBundleDocumentTypes json -o - "$plist" 2>/dev/null || true)"
echo "$types" > "$out/document-types.json"
echo "$types" | grep -q 'com.adobe.pdf\|"pdf"'
check $? "0: the bundle's Info.plist says it opens PDFs (CFBundleDocumentTypes)"
# The rank the released app declares (tauri.macos.conf.json; 0.4.45 shipped
# "Default"). An app the person chose for PDFs stays their choice at any
# rank; "Owner" would claim the type itself, which is Apple's.
echo "$types" | grep -q '"LSHandlerRank" *: *"Default"'
check $? "0: it offers itself for PDFs as an app that opens them, not as their owner (rank Default)"
# Launch Services' own tool. LSREGISTER names another only in the dry run on
# Linux (scripts/ci/dry-run), where there is no Launch Services to tell.
"${LSREGISTER:-/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister}" -f "$app"
check $? "0: Launch Services took this copy of the app"
stop_app

# 1. Closed, then a PDF.
first="$(copy_sample 'first report.pdf')"
from="$(mark)"
open_in_app -- "$first"
check $? "1 cold: the system accepted the file for the app"
wait_said 90 "$from" "$(in_front 'first report.pdf')"
check $? "1 cold: the file is the tab in front"
wait_said 60 "$from" "ui: embedpdf opened first report"
check $? "1 cold: the viewer drew that file"
running; check $? "1 cold: the app is running"
shot 1-cold

# 2. Running, then another: named in an event, never in the arguments.
second="$(copy_sample 'second.pdf')"
from="$(mark)"
open_in_app -- "$second"
wait_said 30 "$from" "finder opened = ["
check $? "2 warm: the running app heard the system's request"
wait_said 60 "$from" "$(in_front 'second.pdf')"
check $? "2 warm: the file is the tab in front"
[ "$(pids | wc -l | tr -d ' ')" = 1 ]
check $? "2 warm: one copy of the app runs"
shot 2-warm

# 3. Three at once.
one="$(copy_sample 'one of three.pdf')"; two="$(copy_sample 'two of three.pdf')"; three="$(copy_sample 'three of three.pdf')"
from="$(mark)"
open_in_app -- "$one" "$two" "$three"
for name in 'one of three.pdf' 'two of three.pdf' 'three of three.pdf'; do
  wait_said 90 "$from" "$(in_front "$name")"
  check $? "3 three at once: $name opened"
done
! said "$from" "could not be read"
check $? "3 three at once: none was turned away"
shot 3-three

# 4. In the background (no window, no Dock icon), then a PDF.
stop_app
open_in_app -g -- --args --background
sleep 10
running; check $? "4 background: the app runs"
fourth="$(copy_sample 'after background.pdf')"
from="$(mark)"
open_in_app -- "$fourth"
wait_said 90 "$from" "$(in_front 'after background.pdf')"
check $? "4 background: the file is the tab in front"
shot 4-background

# 5. An Arabic name.
arabic="$(copy_sample 'عقد الإيجار 2026.pdf')"
from="$(mark)"
open_in_app -- "$arabic"
wait_said 90 "$from" "$(in_front 'عقد الإيجار 2026.pdf')"
check $? "5 Arabic name: the file is the tab in front"
shot 5-arabic

# 6. Open, change, save, read back, open again: the app checks itself.
stop_app
saved="$folder/saved by the check.pdf"
selfcheck="open-save:$saved"
set_env WARRAQ_SELFCHECK "$selfcheck"
source_file="$(copy_sample 'to change and save.pdf')"
from="$(mark)"
open_in_app -- "$source_file"
tries=360
while [ "$tries" -gt 0 ] && ! said "$from" "ui: selfcheck open-save: passed" && ! said "$from" "ui: selfcheck open-save: failed"; do
  sleep 0.5; tries=$((tries - 1))
done
said "$from" "ui: selfcheck open-save: passed"
check $? "6 save: opened, changed, saved, read back and opened again"
[ -s "$saved" ] && [ "$(head -c 5 "$saved")" = "%PDF-" ]
check $? "6 save: the saved file is on the disk, and a PDF"
! ls -a "$folder" | grep -q '^\.zood-saving-'
check $? "6 save: no half-written file is left beside it"
# The viewer's own word that it drew the saved file. The check opens that
# file itself (state/openSaveCheck.ts), not by the door a file from Finder
# comes through, so "opened in front" is never said for it.
wait_said 60 "$from" "ui: embedpdf opened saved by the check"
check $? "6 save: the saved file is the one shown"
shot 6-save
selfcheck=""
unset_env WARRAQ_SELFCHECK

if [ "$failures" -gt 0 ]; then
  echo "open check failed: $failures step(s); see $out/result.txt and $out/debug.log"
  tail -n 80 "$debug" 2>/dev/null
  exit 1
fi
echo "open check passed" | tee "$out/result.txt"
