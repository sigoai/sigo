#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041): run every gate 2 scenario.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT=${1:-$HERE/target/evidence/gate2}
for n in 4 12; do
  for wl in cjk seq htop mixed idle; do
    "$HERE/scripts/gate2.sh" "$n" "$wl" "$OUT"
  done
done
