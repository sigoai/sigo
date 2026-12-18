#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041 round 2) gate 4: pre-warmed hidden Web surface, hidden -> visible switch time.
# Launches the packaged app with the Web surface mounted hidden at launch, then sends real HID cmd+2 / cmd+1
# N times and reads the page probe's "first rAF after the switch" lines.
# Usage: g4-switch.sh <outdir> <tag> [N]   env: WEB_DIR (default apps/web/dist), extra SIGO_POC_* passed through.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT=$1; TAG=$2; N=${3:-20}
S=/private/tmp/claude-501/s/788427695671/scratchpad
APP="$HERE/app/.nsh/out/Sigo NSH PoC.app"
mkdir -p "$OUT"
LOG="$OUT/$TAG.log"
load1() { sysctl -n vm.loadavg | awk '{print $2}'; }
: > "$LOG"
echo "=== load before $(load1)" >> "$LOG"
open -n --stdout "$LOG" --stderr "$LOG" \
  --env SIGO_POC_DIR="$HERE" --env SIGO_POC_PANES="${PANES:-1}" --env SIGO_POC_WEB_DIR="${WEB_DIR:-$ROOT/apps/web/dist}" \
  --env SIGO_POC_WEB_PROBE=1 --env SIGO_POC_WEB_FOCUS="${WEB_FOCUS:-native}" --env SIGO_POC_ACTIVATE=1 \
  ${EXTRA_ENV:-} "$APP"
PID=""
for _ in $(seq 1 60); do
  sleep 1
  PID=$(pgrep -f "Sigo NSH PoC.app/Contents/MacOS" | head -1)
  [ -n "$PID" ] && grep -q "web load" "$LOG" && break
done
[ -z "$PID" ] && { echo "no app"; exit 1; }
(cd "$ROOT" && node tooling/bench/terminal-compare/throughput.ts move --pid "$PID" --move-to "${MOVE_TO:-264,158}" --window 1200x800) >> "$LOG" 2>&1
sleep 5
"$S/activate" "$PID" >> "$LOG"
for i in $(seq 1 "$N"); do
  echo "=== iter $i load $(load1)" >> "$LOG"
  "$S/keys" "$PID" cmd+2 w:900 >> "$LOG" || break
  "$S/keys" "$PID" cmd+1 w:600 >> "$LOG" || break
done
"$S/keys" "$PID" cmd+2 w:1200 >> "$LOG"
if [ "${TYPE_CHECK:-0}" = 1 ]; then
  # Focus restore check: after cmd+1 -> cmd+2, typed keys must land in the page, not in the hidden terminal.
  echo "=== type check" >> "$LOG"
  "$S/keys" "$PID" ime:com.apple.keylayout.ABC cmd+1 w:600 cmd+2 w:700 t:zq w:500 cmd+1 w:700 >> "$LOG"
  W=$("$S/winlist" "$PID" | head -1 | cut -f1); [ -n "$W" ] && screencapture -x -o -l "$W" "$OUT/$TAG-terminal-after-typing.png"
  "$S/keys" "$PID" cmd+2 w:800 >> "$LOG"
  # Give the user's input source back.
  "$S/keys" "$PID" "ime:${RESTORE_IME:-com.tencent.inputmethod.wetype.pinyin}" >> "$LOG"
fi
W=$("$S/winlist" "$PID" | head -1 | cut -f1); [ -n "$W" ] && screencapture -x -o -l "$W" "$OUT/$TAG.png"
echo "=== load after $(load1)" >> "$LOG"
/usr/bin/footprint -p "$PID" > "$OUT/$TAG.footprint.txt" 2>&1 || true
kill "$PID"
sleep 2
grep -o "web switch visible +[0-9.]*ms" "$LOG" | sed 's/.*+//; s/ms//' | sort -n | awk '{a[NR]=$1} END {if (NR) printf "n=%d p50=%s p95=%s max=%s\n", NR, a[int((NR-1)*0.5+0.5)+1], a[int((NR-1)*0.95+0.5)+1], a[NR]}'
