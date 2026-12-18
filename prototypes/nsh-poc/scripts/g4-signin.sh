#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041 round 3) gate 4 shared sign-in against the real Service. Needs the Keychain item
# (service sigo-nsh-poc, account = Service origin) holding a session bearer or PAT, put there by a human.
# The log never contains the credential; any JWT-shaped string is redacted before the log is kept.
# Usage: g4-signin.sh <outdir> [tag]   env: SIGO_POC_SERVICE (https://api.sigo.sh)
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
S=/private/tmp/claude-501/s/788427695671/scratchpad
O=$1; T=${2:-run}; mkdir -p "$O"; L=$O/$T.app.raw.log; : > "$L"
SVC=${SIGO_POC_SERVICE:-https://api.sigo.sh}
echo "load_before $(sysctl -n vm.loadavg | awk '{print $2}')" > "$O/$T.meta"
open -n --stdout "$L" --stderr "$L" --env SIGO_POC_DIR="$HERE" --env SIGO_POC_PANES=1 --env SIGO_POC_TAB=1 --env SIGO_POC_G4=1 \
  --env SIGO_POC_SERVICE="$SVC" --env SIGO_POC_WEB_DIR="$(cd "$HERE/../.." && pwd)/apps/web/dist" --env "SIGO_POC_WEB_PATH=/?service=$SVC" \
  "$HERE/app/.nsh/out/Sigo NSH PoC.app"
sleep 4; PID=$(pgrep -nf "Sigo NSH PoC.app/Contents/MacOS")
for _ in $(seq 1 90); do sleep 1; grep -q "g4 ready #2" "$L" && break; done
sleep "${SNAP_DELAY_S:-10}"
W=$("$S/winlist" "$PID" | head -1 | cut -f1); [ -n "$W" ] && screencapture -x -o -l "$W" "$O/$T-apps-web-with-jwt.png"
for _ in $(seq 1 60); do sleep 1; grep -q "g4 done" "$L" && break; done
sleep 2; [ -n "$W" ] && screencapture -x -o -l "$W" "$O/$T-after-signout.png"
kill "$PID" 2>/dev/null
echo "load_after $(sysctl -n vm.loadavg | awk '{print $2}')" >> "$O/$T.meta"
sed -E 's/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/<REDACTED-JWT>/g' "$L" > "$O/$T.app.log" && rm -f "$L"
grep -E "g4|web error" "$O/$T.app.log"
