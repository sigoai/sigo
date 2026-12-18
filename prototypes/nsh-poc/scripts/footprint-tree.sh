#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041): physical footprint (MiB) of an nsh app process plus its WebKit XPC helpers
# (Web Content, Graphics and Media, Networking), which launchd parents, so they are found by the
# name LaunchServices gives them ("<app name> Web Content", ...). Shells under the PTYs are excluded.
# Usage: footprint-tree.sh <pid> <out-prefix> <app display name>
set -uo pipefail
PID=$1; OUT=$2; NAME=${3:?app display name}
PIDS="$PID"
while IFS= read -r line; do
  case "$line" in
    *\"$NAME\ Web\ Content\"*|*\"$NAME\ Graphics\ and\ Media\"*|*\"$NAME\ Networking\"*) want=1; label=$line ;;
    *pid\ =*) if [ "${want:-0}" = 1 ]; then p=$(echo "$line" | sed -n 's/.*pid = \([0-9]*\).*/\1/p'); PIDS="$PIDS $p"; want=0; fi ;;
  esac
done < <(lsappinfo list 2>/dev/null)
echo "name=$NAME pids=$PIDS" > "$OUT.pids"
/usr/bin/footprint -f bytes --noCategories -p $(echo $PIDS | sed 's/ / -p /g') > "$OUT.footprint.txt" 2>&1
python3 - "$OUT.footprint.txt" <<'PY'
import re, sys
text = open(sys.argv[1]).read()
rows = re.findall(r"^(.+?) \[(\d+)\]: \d+-bit\s+Footprint: (\d+) B", text, re.M)
total = 0
for name, pid, b in rows:
    mib = int(b) / 1048576
    total += mib
    print(f"{pid:>7} {mib:9.1f} MiB  {name}")
print(f"  total {total:9.1f} MiB")
PY
