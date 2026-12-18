#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041 round 3): run the G2 matrix and the G1 regression, each run gated on a quiet
# machine. QUIET RULE: the 1-min load average is <= MAX_LOAD (4) before the run. During the run, G1 and G3
# also need the load <= MAX_LOAD at every sample; G2 instead needs the CPU of every process outside the
# PoC's own process tree <= MAX_EXT_CPU (400%, about 4 cores) at every 1 s sample, because a 12-pane flood
# keeps 12+ threads of its own runnable and lifts the load average past 4 by itself (owner decision,
# 2026-12-18). The raw load during G2 runs is still recorded. A NOISY run is kept (attempt directory) and retried, up to
# TRIES attempts per scenario. Waiting sleeps in STEP_S steps (no busy polling). If no quiet moment
# has come NOTIFY_AFTER_S after BUILT_AT (epoch s), one hc message is sent (marker file, once only).
# Usage: round3-quiet-queue.sh [scenario ...]   scenario = "g2:<panes>:<workload>" | "g1:<nsh|ghostty>:<hz>" | "g3"
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
E=$HERE/evidence/round3
MAX=${MAX_LOAD:-4}
STEP=${STEP_S:-30}
TRIES=${TRIES:-3}
BUILT_AT=${BUILT_AT:-$(date +%s)}
NOTIFY_AFTER_S=${NOTIFY_AFTER_S:-1800}
MARK=$E/.quiet-notified
mkdir -p "$E"
load1() { sysctl -n vm.loadavg | awk '{print $2}'; }
is_quiet() { awk -v l="$(load1)" -v m="$MAX" 'BEGIN{exit !(l<=m)}'; }
quiet() {
  until is_quiet; do
    if [ ! -e "$MARK" ] && [ $(( $(date +%s) - BUILT_AT )) -ge "$NOTIFY_AFTER_S" ] && [ ! -e "$E/.was-quiet" ]; then
      hc send t2k4 "round3: fixes built, waiting for quiet machine (load $(load1)); please pause other agents/tests" >/dev/null 2>&1
      echo "notified $(date +%T) load $(load1)" > "$MARK"
      echo "=== $(date +%T) sent quiet request (load $(load1))"
    fi
    sleep "$STEP"
  done
  touch "$E/.was-quiet"
}
# Max 1-min load recorded during a run (gate2 .threads "load" lines, g1 .meta "load_during" lines).
max_during() { grep -hoE '(^t [0-9]+ load|^load_during) [0-9.]+' "$@" 2>/dev/null | awk '{print $NF}' | sort -g | tail -1; }
run_g2() {
  local n=$1 wl=$2 a dir before during
  for a in $(seq 1 "$TRIES"); do
    quiet
    dir=$E/gate2/a$a; mkdir -p "$dir"
    [ -e "$dir/p$n-$wl.log" ] && { dir=$E/gate2/a$a-$(date +%s); mkdir -p "$dir"; }
    before=$(load1)
    echo "=== $(date +%T) g2 $n x $wl attempt $a load_before $before"
    QUIET_WAIT_STEPS=1 MAX_LOAD=$MAX "$HERE/scripts/gate2.sh" "$n" "$wl" "$dir"
    during=$(max_during "$dir/p$n-$wl.threads")
    ext=$(awk '{print $NF}' "$dir/p$n-$wl.ext" 2>/dev/null | sort -g | tail -1)
    echo "=== $(date +%T) g2 $n x $wl attempt $a load_during_max $during external_cpu_max ${ext:-none}"
    awk -v b="$before" -v e="${ext:-9999}" -v m="$MAX" -v x="${MAX_EXT_CPU:-400}" 'BEGIN{exit !(b<=m && e<=x)}' && { echo "QUIET p$n-$wl a$a (before $before, external cpu max $ext%, load during max $during)" >> "$E/gate2/verdicts.txt"; return; }
    echo "NOISY p$n-$wl a$a (before $before, external cpu max ${ext:-none}%, load during max $during)" >> "$E/gate2/verdicts.txt"
  done
}
run_g1() {
  local who=$1 hz=$2 a dir before during
  for a in $(seq 1 "$TRIES"); do
    quiet
    dir=$E/g1/a$a; mkdir -p "$dir"
    before=$(load1)
    echo "=== $(date +%T) g1 $who $hz attempt $a load_before $before"
    QUIET_WAIT_STEPS=1 MAX_LOAD=$MAX "$HERE/scripts/g1.sh" "$dir" "$who" "$hz"
    during=$(max_during "$dir/$who-${hz}hz.meta")
    if ! grep -q "rc 0" "$dir/$who-${hz}hz.meta" || [ ! -s "$dir/$who-${hz}hz.json" ]; then
      echo "ABORTED $who-${hz}hz a$a (harness rc != 0, e.g. foreground lost)" >> "$E/g1/verdicts.txt"; mv "$dir" "$dir-aborted-$(date +%s)"; continue
    fi
    echo "=== $(date +%T) g1 $who $hz attempt $a load_during_max $during"
    awk -v b="$before" -v d="${during:-99}" -v m="$MAX" 'BEGIN{exit !(b<=m && d<=m)}' && { echo "QUIET $who-${hz}hz a$a" >> "$E/g1/verdicts.txt"; return; }
    echo "NOISY $who-${hz}hz a$a (before $before, during max $during)" >> "$E/g1/verdicts.txt"
  done
}
run_g3() {
  local a
  for a in $(seq 1 "$TRIES"); do
    quiet
    if "$HERE/scripts/g3-ime.sh" "$E/ime" "a$a"; then echo "PASS a$a" >> "$E/ime/verdicts.txt"; return; fi
    echo "RETRY a$a $(tail -2 "$E/ime/a$a.log" | head -1)" >> "$E/ime/verdicts.txt"
  done
}
mkdir -p "$E/gate2" "$E/g1" "$E/ime"
DEFAULT=(g2:12:cjk g2:12:seq g2:12:mixed g2:12:htop g2:12:idle g2:4:cjk g2:4:seq g2:4:htop g2:4:mixed g2:4:idle g1:nsh:120 g1:ghostty:120 g3)
for s in "${@:-${DEFAULT[@]}}"; do
  IFS=: read -r kind a b <<< "$s"
  case $kind in g2) run_g2 "$a" "$b" ;; g1) run_g1 "$a" "$b" ;; g3) run_g3 ;; esac
done
for d in "$E"/gate2/a*; do python3 "$HERE/scripts/gate2-summary.py" "$d" > "$d/summary.md"; done
echo "=== queue done $(date +%T)"
