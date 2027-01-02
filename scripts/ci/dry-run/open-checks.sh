#!/bin/bash
# Tries the two open-a-file checks themselves, on Linux, where the app cannot
# run: ../open-check.ps1 (Windows) and ../open-check.sh (the Mac).
#
#   scripts/ci/dry-run/open-checks.sh [windows] [mac]      both, when none is named
#
# Why: those checks run only on GitHub's Windows and Mac machines, at the end
# of the longest jobs, so a mistake in one of them shows an hour later, as a
# red build of a correct app. On 2026-12-26, before their first real run, they
# held five such mistakes (docs/testing/regressions.md, entries 2 and 3). They
# were found by running the checks here.
#
# How: each check is run whole and unchanged. Only what it asks of the system
# is stood in for (windows.ps1 for the registry, the shell, the window and
# process lists; mac/ for open, plutil, launchctl, pgrep, screencapture and
# lsregister), and the app is stand-in-app.sh: it opens nothing and writes the
# lines the real app writes. Each check is run three times, at the same time:
#   a correct app                                  the check must pass
#   an app that does not bring the second file     the check must fail, at
#     to the front                                   that step and no other
#   an app whose save fails                        the same, at step 6 (and
#     "Windows" keeps .pdf for another program: the double-click must be said
#     to be not proven, never passed)
# and the Windows one a fourth time:
#   an app that does not bring a double-clicked    the same, at step 7
#     file to the front
# and a fifth time:
#   an app that makes a second window when files   the same, at step 3
#     come together (L176)
#
# What this proves: the check's own logic, start to finish. What it cannot:
# the installer, the registry, the shell, Launch Services and the app itself.
# Only the real run on a Windows machine and on a Mac proves those.
#
# Needs bash 4 or later and, for the Windows check, PowerShell 7 (`pwsh` on the
# PATH, or its path in PWSH). PowerShell is a tool on the machine that runs
# this, never a part of the app. A check that cannot be run here is a failure,
# not a pass: name only the one you can run.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
sample="$root/tests/fixtures/layers/layers.pdf"
[ $# -gt 0 ] || set -- windows mac
# The stand-ins find a running program by its command line under /proc.
if [ ! -r /proc/self/cmdline ]; then
  echo "this dry run needs Linux (it reads /proc); on a Mac or Windows the real check is the one to run" >&2
  exit 2
fi
work="$(mktemp -d "${TMPDIR:-/tmp}/zood-open-dry-run.XXXXXX")"
failures=0

# The stand-in app's faults, and the one step each must fail.
faults=("" "no-front:second.pdf" "save-fails" "no-front:double click me while running.pdf" "two-windows")
names=("correct" "second-not-in-front" "save-fails" "double-click-not-in-front" "two-windows")
expects=("" "2 warm: the file is the tab in front" "6 save:" "7 double-click, app running: the file is the tab in front" "3 three at once, app")
says=("a correct app: the check passes" \
  "an app that does not bring the second file to the front: the check fails at that step only" \
  "an app whose save fails: the check fails at step 6 only" \
  "an app that does not bring a double-clicked file to the front: the check fails at step 7 only" \
  "an app that makes a second window for a file: the check fails at step 3 only")
# Windows only: what the check must say of the double-click in each.
tried="7 double-click: tried with the mouse"
clicks=("$tried" "$tried" "7 double-click: NOT PROVEN here" "$tried" "$tried")
cases() { if [ "$1" = windows ]; then echo 0 1 2 3 4; else echo 0 1 2; fi; }

pwsh="${PWSH:-$(command -v pwsh || true)}"
# What the bundle says it opens, as Tauri's bundler writes it from this file.
rank="$(sed -n 's/.*"rank": *"\([A-Za-z]*\)".*/\1/p' "$root/apps/desktop/src-tauri/tauri.macos.conf.json" | head -n 1)"
types="[{\"CFBundleTypeExtensions\":[\"pdf\"],\"CFBundleTypeName\":\"PDF Document\",\"CFBundleTypeRole\":\"Editor\",\"LSHandlerRank\":\"$rank\",\"LSItemContentTypes\":[\"com.adobe.pdf\"]}]"

# (TMPDIR: what a check leaves in the temporary folder stays inside this run's own.)
run_windows() { # run_windows <folder> <fault>
  TMPDIR="$1/tmp" POWERSHELL_TELEMETRY_OPTOUT=1 "$pwsh" -NoLogo -NoProfile -NonInteractive \
    -File "$here/windows.ps1" -Sample "$sample" -Work "$1" -Fault "$2" > "$1/output.txt" 2>&1
  echo $? > "$1/exit"
}
run_mac() { # run_mac <folder> <fault>
  local app="$1/ZOOD PDF.app"
  mkdir -p "$app/Contents/MacOS" "$1/state/spool"
  cp "$here/stand-in-app.sh" "$app/Contents/MacOS/warraq-desktop"
  : > "$app/Contents/Info.plist"
  TMPDIR="$1/tmp" STAND_IN_STATE="$1/state" STAND_IN_FAULT="$2" STAND_IN_DOCUMENT_TYPES="$types" \
    LSREGISTER="$here/mac/lsregister" PATH="$here/mac:$PATH" \
    bash "$root/scripts/ci/open-check.sh" "$app" "$sample" "$1/out" > "$1/output.txt" 2>&1
  echo $? > "$1/exit"
  # Nothing of the stand-in is left running, whatever the check did.
  local pid
  for pid in $("$here/mac/pgrep" -f "^$app/Contents/MacOS/"); do kill -9 "$pid" 2>/dev/null; done
}
judge() { # judge <folder> <system> <which of the cases>
  local code failed
  code="$(cat "$1/exit" 2>/dev/null || echo "no exit code")"
  failed="$(grep -a '^FAILED: ' "$1/output.txt" 2>/dev/null | sort -u)"
  local good=0
  if [ -z "${expects[$3]}" ]; then
    if [ "$code" = 0 ] && [ -z "$failed" ] && grep -aq '^open check passed' "$1/output.txt"; then good=1; fi
  elif [ "$code" != 0 ] && [ "$code" != "no exit code" ] && [ -n "$failed" ] \
    && ! printf '%s\n' "$failed" | grep -vqF -- "FAILED: ${expects[$3]}"; then
    good=1
  fi
  if [ "$2" = windows ] && ! grep -aqF -- "${clicks[$3]}" "$1/output.txt"; then good=0; fi
  if [ "$good" = 1 ]; then
    echo "ok: $2, ${says[$3]}"
  else
    echo "FAILED: $2, ${says[$3]} (exit $code; its output follows)"
    sed 's/^/    /' "$1/output.txt" 2>/dev/null | tail -n 60
    failures=$((failures + 1))
  fi
}

systems=()
for system in "$@"; do
  case "$system" in
    windows)
      if [ -z "$pwsh" ] || ! "$pwsh" -NoLogo -NoProfile -Command 'exit 0' > /dev/null 2>&1; then
        echo "FAILED: windows: PowerShell 7 (pwsh) is not on this machine, so the Windows check was not run"
        failures=$((failures + 1)); continue
      fi;;
    mac) ;;
    *) echo "usage: $0 [windows] [mac]" >&2; exit 2;;
  esac
  systems+=("$system")
  for i in $(cases "$system"); do
    mkdir -p "$work/$system-${names[$i]}/tmp"
    "run_$system" "$work/$system-${names[$i]}" "${faults[$i]}" &
  done
done
wait
for system in ${systems[@]+"${systems[@]}"}; do
  for i in $(cases "$system"); do judge "$work/$system-${names[$i]}" "$system" "$i"; done
done

if [ "$failures" -gt 0 ]; then
  echo "dry run of the open checks failed: $failures; everything it wrote is in $work"
  exit 1
fi
rm -rf "$work"
echo "dry run of the open checks passed"
