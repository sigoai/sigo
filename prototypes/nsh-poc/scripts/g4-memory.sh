#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041 round 2) gate 4: idle memory cost of a pre-warmed hidden Web surface.
# Scene: packaged app, PANES idle panes (default 12) on the built-in display, Terminals tab visible.
#   noweb:   no WebView made (lazy, never opened)
#   prewarm: apps/web mounted hidden at launch (the pre-warm)
# 30 s settle, then 3 footprint samples 10 s apart (app + WebKit XPC helpers).
# Usage: g4-memory.sh <outdir> <noweb|prewarm>
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT=$1; SCENE=$2
mkdir -p "$OUT"
LAZY=0; [ "$SCENE" = noweb ] && LAZY=1
LOG="$OUT/$SCENE.log"
echo "=== load before $(sysctl -n vm.loadavg | awk '{print $2}')" > "$LOG"
open -n --stdout "$LOG" --stderr "$LOG" --env SIGO_POC_DIR="$HERE" --env SIGO_POC_PANES="${PANES:-12}" \
  --env SIGO_POC_WEB_LAZY=$LAZY --env SIGO_POC_WEB_DIR="$ROOT/apps/web/dist" "$HERE/app/.nsh/out/Sigo NSH PoC.app"
sleep 4
PID=$(pgrep -f "Sigo NSH PoC.app/Contents/MacOS" | head -1)
(cd "$ROOT" && node tooling/bench/terminal-compare/throughput.ts move --pid "$PID" --move-to 264,158 --window 1200x800) >> "$LOG" 2>&1
sleep 30
for i in 1 2 3; do
  echo "=== sample $i load $(sysctl -n vm.loadavg | awk '{print $2}')" >> "$LOG"
  "$HERE/scripts/footprint-tree.sh" "$PID" "$OUT/$SCENE-$i" "Sigo NSH PoC" | tee -a "$LOG" | tail -1
  sleep 10
done
kill "$PID"; sleep 2
