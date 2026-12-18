#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041 round 2) gate 4: does a Web surface load without a loopback server?
# Usage: g4-noloopback.sh <outdir> <tag> <impl> <webdir>   (impl: file | scheme-html | scheme-src | loopback)
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
S=/private/tmp/claude-501/s/788427695671/scratchpad
OUT=$1; TAG=$2; IMPL=$3; DIR=$4
APP="${APP:-$HERE/app/.nsh/out/Sigo NSH PoC.app}"
mkdir -p "$OUT"; LOG="$OUT/$TAG.log"
echo "=== load before $(sysctl -n vm.loadavg | awk '{print $2}')" > "$LOG"
open -n --stdout "$LOG" --stderr "$LOG" --env SIGO_POC_DIR="$HERE" --env SIGO_POC_PANES=1 --env SIGO_POC_TAB=1 \
  --env SIGO_POC_WEB_IMPL="$IMPL" --env SIGO_POC_WEB_DIR="$DIR" --env SIGO_POC_WEB_TRACE=1 --env SIGO_POC_WEB_PROBE=1 "$APP"
sleep "${WAIT_S:-10}"
PID=$(pgrep -f "Sigo NSH PoC.app/Contents/MacOS" | head -1)
W=$("$S/winlist" "$PID" | head -1 | cut -f1); [ -n "$W" ] && screencapture -x -o -l "$W" "$OUT/$TAG.png"
kill "$PID"; sleep 1
grep -cE "scheme .* bytes" "$LOG" | sed 's/^/scheme responses: /'
grep -E "sigo-web|web (load|error|loadStart|timing)|not granted|denied|ERR_|\"kind\":\"(err|rejection)" "$LOG" | cut -c1-300 | head -14
