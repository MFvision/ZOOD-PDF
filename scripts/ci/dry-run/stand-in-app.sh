#!/bin/bash
# The app's part in a dry run of the open checks (open-checks.sh, beside this
# file): it opens nothing, and writes to WARRAQ_DEBUG_LOG the lines the real
# app writes when it does, so that the checks' own logic can be run where the
# app cannot (a Linux session has no Windows and no Mac).
#
# Every line here is one the app says, and where:
#   command line files = [..]        src-tauri/src/lib.rs, setup
#   second launch files = [..]       lib.rs, second_launch (Windows)
#   finder opened = [..]             lib.rs, opened_from_finder (Mac)
#   ui: outside: <name> opened in front, ...could not be read
#                                    packages/ui/src/state/AppContext.tsx
#   ui: embedpdf opened <name>       packages/ui/src/embed/EmbedViewer.tsx
#   ui: selfcheck open-save: ...     packages/ui/src/state/openSaveCheck.ts
# tests/desktop_contract.rs holds the checks to the same lines. When the app's
# words change, change them here too, or a dry run proves nothing.
#
# STAND_IN_MODE     windows: files come in the arguments, and a second launch
#                   hands its own to the copy that runs; mac: files come as
#                   events, which dry-run's `open` leaves in the spool.
# STAND_IN_FAULT    what this "app" gets wrong, to see the check catch it:
#                   no-front:<name>  that file is not said to be in front
#                   save-fails       the open-save check cannot write
STAND_IN_STATE="${STAND_IN_STATE:?the folder this stand-in keeps its state in}"
mode="${STAND_IN_MODE:-windows}"; fault="${STAND_IN_FAULT:-}"
mkdir -p "$STAND_IN_STATE/spool"
log() {
  if [ -n "${WARRAQ_DEBUG:-}" ] && [ -n "${WARRAQ_DEBUG_LOG:-}" ]; then
    printf 'warraq: %s\n' "$1" >> "$WARRAQ_DEBUG_LOG"
  fi
}
names() { local out="" f; for f in "$@"; do out="$out${out:+, }\"$f\""; done; printf '[%s]' "$out"; }
# "A window is showing": a file the stand-in for the window list looks for.
show() { : > "$STAND_IN_STATE/window.$$"; }
checked=0
opened() {
  local f="$1" name; name="$(basename "$f")"
  if [ ! -f "$f" ]; then log "ui: outside: $name could not be read: gone"; return; fi
  show
  [ "$fault" = "no-front:$name" ] || log "ui: outside: $name opened in front"
  log "ui: embedpdf opened $name"
  # The open-save check starts once the first file is open.
  if [[ "${WARRAQ_SELFCHECK:-}" == open-save:* ]] && [ "$checked" = 0 ]; then
    checked=1
    local target="${WARRAQ_SELFCHECK#open-save:}"
    log "ui: selfcheck open-save: start, saving to $(basename "$target")"
    if [ "$fault" = "save-fails" ]; then
      log "ui: selfcheck open-save: failed E_IO: the file could not be written"
    else
      cp "$f" "$target"
      log "ui: selfcheck open-save: saved $(wc -c < "$target" | tr -d ' ') bytes"
      log "ui: selfcheck open-save: passed"
      log "ui: embedpdf opened $(basename "$target")"
    fi
  fi
}

background=0; files=()
for a in "$@"; do
  if [ "$a" = "--background" ]; then background=1; elif [ -f "$a" ]; then files+=("$a"); fi
done
# One copy runs (tauri-plugin-single-instance): a second launch hands over and
# ends. The first copy runs while the program with its number is this one (an
# ended copy has an empty command line; another program has another's).
if [ "$mode" = windows ] && [ -f "$STAND_IN_STATE/primary" ] \
  && { tr '\0' '\n' < "/proc/$(cat "$STAND_IN_STATE/primary")/cmdline"; } 2>/dev/null | grep -qxF "$0"; then
  tmp="$STAND_IN_STATE/spool/.$$"
  { printf '%s\n' "$background"; for f in "${files[@]}"; do printf '%s\n' "$f"; done; } > "$tmp"
  mv "$tmp" "$STAND_IN_STATE/spool/$(date +%s%N).$$"
  exit 0
fi
echo $$ > "$STAND_IN_STATE/primary"
log "command line files = $(names "${files[@]}")"
# open_queue::editor_at_start: no window for a background start without files.
if [ "$background" = 0 ] || [ ${#files[@]} -gt 0 ]; then show; fi
for f in "${files[@]}"; do opened "$f"; done
while :; do
  for s in "$STAND_IN_STATE"/spool/*; do
    [ -f "$s" ] || continue
    mapfile -t lines < "$s"; rm -f "$s"
    from_background="${lines[0]}"; got=("${lines[@]:1}")
    if [ "$mode" = mac ]; then
      log "finder opened = $(names "${got[@]}")"
    else
      log "second launch files = $(names "${got[@]}")"
    fi
    # open_queue::editor_for_second_launch.
    if [ ${#got[@]} -gt 0 ] || [ "$from_background" = 0 ]; then show; fi
    for f in "${got[@]}"; do opened "$f"; done
  done
  sleep 0.1
done
