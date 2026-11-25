#!/bin/sh
# Makes zood-pdf-site.zip: only what the website serves, ready to upload into
# a static host's web root (Hostinger: public_html of pdf.zoodrealty.com). Run from
# anywhere: sh website/tools/pack.sh [output.zip]
# The licensed brand font is not in the zip: the pages load it from the ZOOD Hub
# (README.md, Fonts). The support relay's notes and sample settings stay out too.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-"$here/zood-pdf-site.zip"}
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
rm -f "$out"
cd "$here"
git ls-files -- . ':!tools' ':!README.md' ':!Dockerfile' ':!Caddyfile' ':!.dockerignore' \
  ':!.gitignore' ':!package.json' ':!api/support/README.md' ':!api/support/config.sample.php' \
  >/tmp/zood-site-files.$$
zip -q -X "$out" -@ </tmp/zood-site-files.$$
rm -f /tmp/zood-site-files.$$
echo "$out ($(wc -c <"$out" | tr -d ' ') bytes)"
