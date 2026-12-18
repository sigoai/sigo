#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041 round 2) gate 1: key-to-pixel (tooling/bench/key-to-pixel, ADR-0019 harness, unchanged)
# for Ghostty and the NSH PoC in the same session, on the 120 Hz built-in display and the 60 Hz Dell.
# Usage: g1.sh <outdir> <ghostty|nsh> <120|60> [tag-suffix]   env: PRESENT (nsh: immediate|fifo), MAX_LOAD (4)
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
S=/private/tmp/claude-501/s/788427695671/scratchpad
OUT=$1; WHO=$2; HZ=$3; SUF=${4:-}
mkdir -p "$OUT"
load1() { sysctl -n vm.loadavg | awk '{print $2}'; }
# Built-in Retina (120 Hz) at origin 0,0; Dell (60 Hz) at origin 1920,-1080.
case $HZ in 120) MOVE=264,158 ;; 60) MOVE=2100,-1000 ;; esac
for _ in $(seq 1 ${QUIET_WAIT_STEPS:-80}); do
  awk -v l="$(load1)" -v m="${MAX_LOAD:-4}" 'BEGIN{exit !(l<=m)}' && break
  sleep 15
done
TAG="$WHO-${HZ}hz$SUF"
META="$OUT/$TAG.meta"
echo "load_before $(load1)" > "$META"
if [ "$WHO" = ghostty ]; then
  open -na Ghostty --args --config-default-files=false --font-family=Menlo --font-size=14 --cursor-style-blink=false \
    --window-save-state=never --command="$S/clean-zsh.sh"
  sleep 4
  PID=$(pgrep -n -x ghostty)
  TERM_ARGS=(--terminal ghostty --roi 0,30,1200,760 --font 'Menlo 14')
else
  open -n --stdout "$OUT/$TAG.app.log" --stderr "$OUT/$TAG.app.log" --env SIGO_POC_DIR="$HERE" --env SIGO_POC_PANES=1 \
    --env SIGO_POC_ACTIVATE=1 --env SIGO_POC_WEB_LAZY=1 --env SIGO_POC_WEB_URL=about:blank --env SIGO_POC_WEB_DIR= \
    --env SIGO_POC_PRESENT="${PRESENT:-immediate}" --env SIGO_POC_STATS_MS=5000 "$HERE/app/.nsh/out/Sigo NSH PoC.app"
  sleep 5
  PID=$(pgrep -f "Sigo NSH PoC.app/Contents/MacOS" | head -1)
  TERM_ARGS=(--terminal nsh-poc --roi 8,92,1180,680 --font 'JetBrains Mono 14')
fi
[ -z "$PID" ] && { echo "no pid"; exit 1; }
(cd "$ROOT" && node tooling/bench/terminal-compare/throughput.ts move --pid "$PID" --move-to "$MOVE" --window 1200x800) >> "$META" 2>&1
sleep 2
"$S/activate" "$PID" >> "$META"
sleep 1
( while sleep 5; do echo "load_during $(load1)"; done ) >> "$META" &
LP=$!
(cd "$ROOT" && node tooling/bench/key-to-pixel/cli.ts run --pid "$PID" --samples 120 --warmup 5 "${TERM_ARGS[@]}" \
  --select-input-source com.apple.keylayout.ABC --output "$OUT/$TAG.json") > "$OUT/$TAG.out" 2>&1
RC=$?
kill $LP 2>/dev/null
echo "load_after $(load1) rc $RC" >> "$META"
kill "$PID" 2>/dev/null
sleep 2
tail -3 "$OUT/$TAG.out"
awk '/load_during/ {s+=$2; n++; if ($2>m) m=$2} END {if (n) printf "load during: mean %.1f max %.1f (n=%d)\n", s/n, m, n}' "$META"
