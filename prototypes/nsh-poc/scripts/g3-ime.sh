#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041 round 3) gate 3 regression: WeType pinyin preedit + single commit in vim on the
# packaged single-pane PoC. Writes <outdir>/<tag>.log with file bytes; exit 0 only if the saved file is
# exactly e4bda0 e5a5bd 0a (one commit of 你好) and the target stayed frontmost.
# Usage: g3-ime.sh <outdir> <tag>
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
S=/private/tmp/claude-501/s/788427695671/scratchpad
SE=/private/tmp/claude-501/s/213925574483/scratchpad/setime
O=$1; T=$2; mkdir -p "$O"; L=$O/$T.log
F=$(mktemp -d)/ime.txt
echo "load_before $(sysctl -n vm.loadavg | awk '{print $2}')" > "$L"
open -n --stdout "$O/$T.app.log" --stderr "$O/$T.app.log" --env SIGO_POC_DIR="$HERE" --env SIGO_POC_PANES=1 --env SIGO_POC_ACTIVATE=1 \
  --env SIGO_POC_WEB_LAZY=1 --env SIGO_POC_WEB_URL=about:blank --env SIGO_POC_WEB_DIR= --env "SIGO_POC_SHELL=/usr/bin/vim -u NONE -N $F" \
  "$HERE/app/.nsh/out/Sigo NSH PoC.app"
sleep 5
PID=$(pgrep -nf "Sigo NSH PoC.app/Contents/MacOS"); echo "pid $PID" >> "$L"
(cd "$HERE/../.." && node tooling/bench/terminal-compare/throughput.ts move --pid "$PID" --move-to 264,158 --window 1200x800) >> "$L" 2>&1
sleep 1
ok=1
step() { "$S/keys" "$PID" "$@" >> "$L" 2>&1 || ok=0; }
"$S/activate" "$PID" >> "$L"; sleep 1
step act w:500 t:i w:300
"$SE" com.tencent.inputmethod.wetype.pinyin >> "$L"; sleep 1
step act w:300 t:nihao w:900
W=$("$S/winlist" "$PID" | head -1 | cut -f1)
screencapture -x -o -l "$W" "$O/$T-preedit.png"
screencapture -x -R 0,0,1728,1117 "$O/$T-preedit-screen.png"
"$S/winlist" "$PID" >> "$L"
for p in $(pgrep -f "WeType.app/Contents/MacOS/WeType"); do "$S/winlist" "$p" 2>/dev/null | sed "s/^/wetype-window: /" >> "$L"; done
step space w:700
screencapture -x -o -l "$W" "$O/$T-commit.png"
"$SE" com.apple.keylayout.ABC >> "$L"; sleep 0.5
step esc w:200 "t::wq" enter w:900
B=$(od -An -tx1 "$F" 2>/dev/null | tr -d ' \n')
echo "file_bytes $B frontmost_ok $ok load_after $(sysctl -n vm.loadavg | awk '{print $2}')" >> "$L"
kill "$PID" 2>/dev/null
"$SE" com.tencent.inputmethod.wetype.pinyin >> "$L"
[ "$ok" = 1 ] && [ "$B" = e4bda0e5a5bd0a ]
