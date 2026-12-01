#!/bin/sh
# Packs the Claude Desktop extension. Usage: mcpb/build.sh <out.mcpb> [server address] [CA certificate to ship]
# The address becomes the 서버 주소 filled in at install; a CA shipped is trusted without anyone picking it.
set -eu
out=$1
url=${2:-}
ca=${3:-}
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/server"
cp "$here/server/bridge.js" "$work/server/"
if [ -n "$url" ]; then
  python3 - "$here/manifest.json" "$work/manifest.json" "$url" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], encoding='utf-8'))
m['user_config']['url']['default'] = sys.argv[3]
json.dump(m, open(sys.argv[2], 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
PY
else
  cp "$here/manifest.json" "$work/"
fi
if [ -n "$ca" ]; then cp "$ca" "$work/ca.crt"; fi
case $out in /*) ;; *) out=$(pwd)/$out ;; esac
rm -f "$out"
(cd "$work" && zip -qr "$out" .)
echo "$out"
