#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041): gate 2 heavy scenarios again after a change.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT=${1:?outdir}
for s in "4 seq" "4 cjk" "12 cjk" "12 seq" "12 mixed"; do
  set -- $s
  "$HERE/scripts/gate2.sh" "$1" "$2" "$OUT"
done
