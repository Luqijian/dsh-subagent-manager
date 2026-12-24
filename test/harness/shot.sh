#!/usr/bin/env bash
# usage: shot.sh <name> "<query>" [WxH]  -- headless render of the harness: PNG + DOM facts JSON
# Runs the repository harness directly (client.js is copied from the plugin root first).
set -u
name="$1"; qs="$2"; size="${3:-900x760}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
cp "$root/client.js" "$here/client.js"
out="$here/shots"; mkdir -p "$out"
url="file://$here/index.html?$qs"
common=(--headless=new --disable-gpu --hide-scrollbars --window-size="$size" --virtual-time-budget=4000 --user-data-dir=/tmp/dshq/chrome-profile)
google-chrome "${common[@]}" --screenshot="$out/$name.png" "$url" >/dev/null 2>&1
google-chrome "${common[@]}" --dump-dom "$url" 2>/dev/null \
  | sed -n 's/.*<pre id="result">\(.*\)<\/pre>.*/\1/p' \
  | python3 -c 'import sys,json,html
raw=html.unescape(sys.stdin.read().strip())
try:
    d=json.loads(raw)
except Exception:
    print("NO-RESULT", raw[:300]); sys.exit(1)
if "error" in d: print("HARNESS-ERROR", d["error"]); sys.exit(1)
print(json.dumps(d, ensure_ascii=False, indent=1)[:6000])'
echo "  -> $out/$name.png ($(stat -c %s "$out/$name.png" 2>/dev/null) bytes)"
