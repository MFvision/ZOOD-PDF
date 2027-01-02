#!/bin/bash
# Opens the iPhone Duo simulator flat, as a person does: with the "Open" button
# of Xcode's Device Hub. Neither simctl nor XCTest can (Xcode 27.1, Apple's
# forum threads 847883 and 854490). Says what it found, and never fails a run:
# on a Duo left folded the test for columns leaves itself out, and says so.
device=$1
hub=$(find "$(xcode-select -p)/.." -maxdepth 3 -name '*.app' \( -name 'Device*Hub*' -o -name 'Simulator.app' \) 2>/dev/null | sort | head -1)
echo "the Duo is shown by: ${hub:-nothing found}"
[ -n "$hub" ] || exit 0
open "$hub" --args -CurrentDeviceUDID "$device" || exit 0
sleep 40
name=$(basename "$hub" .app)
# Not `timeout`: a Mac has none.
osascript - "$name" <<'S' &
on run argv
  tell application "System Events" to tell process (item 1 of argv)
    set frontmost to true
    set said to ""
    repeat with shown in windows
      repeat with part in (entire contents of shown)
        try
          if role of part is "AXButton" or role of part is "AXRadioButton" then
            set called to (description of part as text) & "/" & (title of part as text)
            set said to said & called & "; "
            if called starts with "Open/" or called ends with "/Open" then
              perform action "AXPress" of part
              set said to said & "(pressed) "
            end if
          end if
        end try
      end repeat
    end repeat
    return "buttons: " & said
  end tell
end run
S
asked=$!
for _ in $(seq 60); do kill -0 "$asked" 2>/dev/null || break; sleep 1; done
kill "$asked" 2>/dev/null
sleep 5
xcrun simctl io "$device" enumerate 2>&1 | head -40
# The other way there may be: a window of another size, for the next time.
xcrun devicectl device appResize --help 2>&1 | head -40
exit 0
