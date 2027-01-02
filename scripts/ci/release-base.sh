#!/usr/bin/env bash
# Refuses to build a release from a commit that lacks work already merged into
# `app`. Releases are cut from the branch being worked on, and on 2026-10-31 one
# such branch (pull request #116) did not have the Arabic scan reading (#117)
# that people had just been given: built as it was, the update would have taken
# it away again, with every check green.
#
#   scripts/ci/release-base.sh [commit] [app]     (default: HEAD origin/app)
#
# The website and the documents are not in the app, so a merge that touched
# nothing else does not count. Needs the whole history (fetch-depth: 0).
set -euo pipefail
commit="${1:-HEAD}"
app="${2:-origin/app}"

if ! git merge-base "$commit" "$app" > /dev/null; then
  echo "::error::$commit shares no history with $app: this is not the app's tree (CLAUDE.md, \"Start here\")"
  exit 1
fi
missing="$(git log --no-merges --format='%h %s' "$commit..$app" -- packages apps)"
if [ -n "$missing" ]; then
  echo "::error::this release lacks work that is already in app. Merge app into the branch (git merge origin/app), then build again."
  echo "$missing"
  exit 1
fi
echo "the release has everything app has"
