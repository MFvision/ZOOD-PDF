#!/bin/bash
# In a dry run of the Windows check (windows.ps1), the installer's part: put
# the program where the registered open command says it is. Called as the real
# one is, with /S.
to="${STAND_IN_INSTALL_TO:?where the program goes}"
[ "${1:-}" = "/S" ] || exit 2
mkdir -p "$(dirname "$to")" && cp "$(dirname "$0")/stand-in-app.sh" "$to" && chmod +x "$to"
