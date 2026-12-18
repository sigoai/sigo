#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041) gate 2: N panes at full output on the 120 Hz display.
# Per scenario: launch, warm up, then sample for SAMPLE_S seconds:
#  - nsh's own performance monitor log (target nsh::fps: TICK gaps, MAIN per frame, CPU, MEM)
#  - per-pane render-thread CPU and frame gaps from sigo-native (Sigo.stats every 5 s)
#  - main-thread and process CPU from `ps -M` once a second
# Usage: gate2.sh <panes> <workload|idle> <outdir>
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
PANES=$1; WL=$2; OUT=$3; WARM=${WARM_S:-20}; SAMPLE=${SAMPLE_S:-30}
mkdir -p "$OUT"
# Round 2: wait (bounded) for a quiet machine; record 1-min load average before and during the run.
load1() { sysctl -n vm.loadavg | awk '{print $2}'; }
for _ in $(seq 1 ${QUIET_WAIT_STEPS:-40}); do
  awk -v l="$(load1)" -v m="${MAX_LOAD:-4}" 'BEGIN{exit !(l<=m)}' && break
  sleep 15
done
TAG="p${PANES}-${WL}"
LOG="$OUT/$TAG.log"
export SIGO_POC_PANES=$PANES SIGO_POC_STATS_MS=5000 NSH_FPS=hidden
[ "$WL" != idle ] && export SIGO_POC_WORKLOAD=$WL || unset SIGO_POC_WORKLOAD
: > "$LOG"; echo "=== load before $(load1)" >> "$LOG"; "$HERE/scripts/run.sh" -v >> "$LOG" 2>&1 &
RUNPID=$!
PID=""
for _ in $(seq 1 120); do
  sleep 1
  PID=$(pgrep -f "app/target/release/nsh-app-sigo-native-macos-host" | head -1)
  [ -n "$PID" ] && grep -q "app start" "$LOG" && break
done
[ -z "$PID" ] && { echo "no app"; kill $RUNPID; exit 1; }
# Pin the window to the built-in 120 Hz display (origin 0,0, 1728x1117 pt): nsh restores the last
# window frame, which may be on a 60 Hz monitor. MOVE_TO/WINDOW override.
sleep 2
(cd "$HERE/../.." && node tooling/bench/terminal-compare/throughput.ts move --pid "$PID" --move-to "${MOVE_TO:-264,158}" --window "${WINDOW:-1200x800}") >> "$LOG" 2>&1
sleep "$WARM"
echo "=== sample start $(date +%s)" >> "$LOG"
: > "$OUT/$TAG.threads"
for _ in $(seq 1 "$SAMPLE"); do
  { echo "t $(date +%s) load $(load1)"; ps -M -p "$PID" | cut -c1-60; ps -o pcpu=,rss= -p "$PID"; } >> "$OUT/$TAG.threads"
  # Round 3: CPU of every process outside the PoC's own process tree (run.sh -> nsh -> host -> shells -> workloads),
  # so outside noise can be told apart from the load the workload itself creates.
  ps -Ao pid=,ppid=,pcpu= | awk -v root="$RUNPID" -v t="$(date +%s)" '{p[$1]=$2; c[$1]=$3} END {for (i in p) {j=i; own=0; for (k=0;k<64 && j>1;k++) {if (j==root) {own=1; break} j=p[j]} if (own) s+=c[i]; else e+=c[i]} printf "ext %s own %.1f external %.1f\n", t, s, e}' >> "$OUT/$TAG.ext"
  sleep 1
done
echo "=== sample end $(date +%s)" >> "$LOG"
/private/tmp/claude-501/s/788427695671/scratchpad/winlist "$PID" >> "$LOG"
/usr/bin/footprint -p "$PID" > "$OUT/$TAG.footprint.txt" 2>&1 || true
S=/private/tmp/claude-501/s/788427695671/scratchpad
W=$($S/winlist "$PID" | head -1 | cut -f1); [ -n "$W" ] && screencapture -x -o -l "$W" "$OUT/$TAG.png"
pkill -P $RUNPID 2>/dev/null; kill $RUNPID 2>/dev/null; pkill -f "app/target/release/nsh-app-sigo-native-macos-host"
sleep 3
echo "$TAG done pid=$PID"
