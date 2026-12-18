#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041 round 2): run the remaining load-sensitive measurements one by one, each gated on
# a quiet machine (1-min load <= MAX_LOAD). Every script records load before and during its run.
# Usage: round2-quiet-queue.sh   env: MAX_LOAD (4), WAIT_STEPS (15 s steps per item, default 240 = 1 h)
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
E=$HERE/evidence/round2
W=${WAIT_STEPS:-240}
quiet() { for _ in $(seq 1 "$W"); do
  awk -v l="$(sysctl -n vm.loadavg | awk '{print $2}')" -v m="${MAX_LOAD:-4}" 'BEGIN{exit !(l<=m)}' && return
  sleep 15; done; }
step() { echo "=== $(date +%T) load $(sysctl -n vm.loadavg | awk '{print $2}') start: $*"; "$@"; echo "=== $(date +%T) done: $*"; }
# Gate 2 reruns for the worst / invalid scenarios.
for s in "12 cjk" "12 mixed" "4 cjk" "12 seq"; do
  set -- $s
  QUIET_WAIT_STEPS=$W step "$HERE/scripts/gate2.sh" "$1" "$2" "$E/gate2-run2"
done
python3 "$HERE/scripts/gate2-summary.py" "$E/gate2-run2"
# A/B: same worst case with the render-thread QoS class left at the default.
SIGO_POC_QOS=0 QUIET_WAIT_STEPS=$W step "$HERE/scripts/gate2.sh" 12 cjk "$E/gate2-run2-noqos"
python3 "$HERE/scripts/gate2-summary.py" "$E/gate2-run2-noqos"
# Gate 4 memory (footprint is not latency-sensitive, but load is still recorded).
quiet; step "$HERE/scripts/g4-memory.sh" "$E/g4mem" noweb
quiet; step "$HERE/scripts/g4-memory.sh" "$E/g4mem" prewarm
# Gate 1: Ghostty and NSH in the same session, 120 Hz then 60 Hz.
for hz in 120 60; do
  QUIET_WAIT_STEPS=$W step "$HERE/scripts/g1.sh" "$E/g1" ghostty "$hz"
  QUIET_WAIT_STEPS=$W step "$HERE/scripts/g1.sh" "$E/g1" nsh "$hz"
done
/private/tmp/claude-501/s/213925574483/scratchpad/setime com.tencent.inputmethod.wetype.pinyin
# Gate 4 switch on real apps/web (20 iterations) and the focus / typing check.
quiet; step "$HERE/scripts/g4-switch.sh" "$E/g4switch" appsweb 20
quiet; TYPE_CHECK=1 EXTRA_ENV="--env SIGO_POC_WEB_KEEPSEL=1" step "$HERE/scripts/g4-switch.sh" "$E/g4switch" focus 3
/private/tmp/claude-501/s/213925574483/scratchpad/setime com.tencent.inputmethod.wetype.pinyin
echo "=== queue done $(date +%T)"
