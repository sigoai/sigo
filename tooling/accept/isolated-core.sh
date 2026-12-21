#!/usr/bin/env bash
#
# isolated-core.sh - Single entry point for an isolated acceptance core (up / desktop / status / down).
#
# Usage (from the repository root):
#   ROOT=$(bash tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
#   bash tooling/accept/isolated-core.sh desktop "$ROOT"   # optional: launch desktop workbench using local discovery
#   bash tooling/accept/isolated-core.sh status "$ROOT"    # report this instance's processes, versions, and ownership
#   bash tooling/accept/isolated-core.sh down "$ROOT"      # clean up only this ROOT's desktop, daemon, core, and directory
#
# up creates temporary HOME / XDG / SIGO_STATE_DIR, writes vars to $ROOT/env.sh, records ownership and
# core PID/version in $ROOT/instance.json, and starts core and the probe. The probe's `hc run` JSON is
# written to $ROOT/probe-run.json, with sideband socket at $ROOT/probe.sock. stdout prints only the ROOT
# line; logs go to stderr. On any failure, the script stops only the core it started and removes only its
# own ROOT. hc commands run only after HC_SOCKET is asserted to reside under this ROOT, never touching the
# daily core, shared dev core, or formal service.
set -Eeuo pipefail

PREFIX=${SIGO_ACCEPT_ROOT_PREFIX:-/tmp/sigo-accept.}
PYTHON=${PYTHON:-python3}
ACTIVE_ROOT=""
ACTIVE_CORE_STARTED=0

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
info() { printf '%s\n' "$*" >&2; }

# Clear variables inherited from a herdr terminal or daily shell that could redirect hc elsewhere.
scrub() {
  unset HC_SOCKET HC_SESSION HC_TERMINAL_SOCKET HC_TERMINAL_ID HC_SCOPE \
    SIGO_WEB_ORIGIN SIGO_CORE_SOCKETS || true
}

require_root() {
  local root="${1:-}"
  [ -n "$root" ] || die "ROOT is required"
  case "$root" in "$PREFIX"*) ;; *) die "ROOT must start with ${PREFIX}: '$root'" ;; esac
  [ "$root" != "$PREFIX" ] || die "ROOT must name a temporary directory under ${PREFIX}"
  case "$root" in *"/../"*|*"/..") die "ROOT must not contain parent-directory segments: '$root'" ;; esac
}

# Load variables for ROOT and assert that sockets and state belong to this ROOT.
load() {
  local root="${1:-}"
  require_root "$root"
  [ -f "$root/env.sh" ] || die "Missing $root/env.sh"
  scrub
  # shellcheck disable=SC1091
  . "$root/env.sh"
  case "${HC_SOCKET:-}" in "$root"/*) ;; *) die "HC_SOCKET is not under $root: '${HC_SOCKET:-}'" ;; esac
  case "${SIGO_STATE_DIR:-}" in "$root"/*) ;; *) die "SIGO_STATE_DIR is not under $root: '${SIGO_STATE_DIR:-}'" ;; esac
}

repo_root() { git rev-parse --show-toplevel; }

write_metadata() {
  local root="$1" session="$2" owner="$3" core_status="$4"
  "$PYTHON" - "$root" "$session" "$owner" "$core_status" <<'PY'
import json
import os
import subprocess
import sys
import time

root, session, owner, core_status_path = sys.argv[1:5]
try:
    with open(core_status_path, "r", encoding="utf-8") as handle:
        status = json.load(handle)
except Exception:
    status = {}
pid = status.get("pid") if isinstance(status.get("pid"), int) else None
version = status.get("version") if isinstance(status.get("version"), str) else None
start_time = None
if pid:
    try:
        start_time = subprocess.check_output(
            ["ps", "-o", "lstart=", "-p", str(pid)], text=True
        ).strip()
    except Exception:
        start_time = None
core = {
    "socket": os.path.join(root, "herdr-core", f"{session}.sock"),
    "pid": pid,
    "version": version,
}
if start_time:
    core["startTime"] = start_time
try:
    owner_pid = int(owner)
except ValueError:
    owner_pid = None
metadata = {
    "schemaVersion": 1,
    "kind": "acceptance",
    "instanceId": session,
    "root": root,
    "session": session,
    "ownerPid": owner_pid,
    "stateDirectory": os.path.join(root, "sigo-state"),
    "core": core,
    "desktop": None,
    "createdAt": int(time.time()),
}
target = os.path.join(root, "instance.json")
temporary = f"{target}.tmp"
with open(temporary, "w", encoding="utf-8") as handle:
    json.dump(metadata, handle, indent=2)
    handle.write("\n")
os.chmod(temporary, 0o600)
os.replace(temporary, target)
PY
}

update_desktop_metadata() {
  local root="$1" pid="$2" start_time="$3" log_path="$4"
  "$PYTHON" - "$root/instance.json" "$pid" "$start_time" "$log_path" <<'PY'
import json
import os
import sys

target, pid, start_time, log_path = sys.argv[1:5]
try:
    with open(target, "r", encoding="utf-8") as handle:
        metadata = json.load(handle)
except Exception:
    metadata = {"schemaVersion": 1, "kind": "acceptance"}
desktop = {"pid": int(pid), "log": log_path}
if start_time:
    desktop["startTime"] = start_time
metadata["desktop"] = desktop
temporary = f"{target}.tmp"
with open(temporary, "w", encoding="utf-8") as handle:
    json.dump(metadata, handle, indent=2)
    handle.write("\n")
os.chmod(temporary, 0o600)
os.replace(temporary, target)
PY
}

metadata_value() {
  local root="$1" path="$2"
  "$PYTHON" - "$root/instance.json" "$path" <<'PY' 2>/dev/null || true
import json
import sys

try:
    with open(sys.argv[1], "r", encoding="utf-8") as handle:
        value = json.load(handle)
except Exception:
    raise SystemExit(0)
for key in sys.argv[2].split("."):
    if isinstance(value, dict):
        value = value.get(key)
    else:
        value = None
        break
if value is not None:
    print(value)
PY
}

process_start_time() {
  ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//;s/ *$//' || true
}

wait_for_exit() {
  local pid="$1" attempts="${2:-50}" index=0
  while [ "$index" -lt "$attempts" ]; do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.1
    index=$((index + 1))
  done
  ! kill -0 "$pid" 2>/dev/null
}

cleanup_failed_up() {
  local code=$?
  trap - ERR INT TERM HUP
  set +e
  if [ "$code" -eq 0 ]; then code=1; fi
  if [ -n "$ACTIVE_ROOT" ] && [ -d "$ACTIVE_ROOT" ]; then
    if [ "$ACTIVE_CORE_STARTED" = "1" ] && [ -f "$ACTIVE_ROOT/env.sh" ]; then
      (
        load "$ACTIVE_ROOT"
        hc server stop >/dev/null 2>&1
      ) || true
      core_pid=$(metadata_value "$ACTIVE_ROOT" "core.pid")
      if [ -n "$core_pid" ] && kill -0 "$core_pid" 2>/dev/null; then
        kill -TERM "$core_pid" 2>/dev/null || true
        wait_for_exit "$core_pid" 20 || kill -KILL "$core_pid" 2>/dev/null || true
      fi
    fi
    rm -rf "$ACTIVE_ROOT"
    info "Cleaned up incomplete isolated core $ACTIVE_ROOT"
  fi
  ACTIVE_ROOT=""
  ACTIVE_CORE_STARTED=0
  exit "$code"
}

cmd_up() {
  command -v hc >/dev/null || die "hc not found on PATH"
  command -v "$PYTHON" >/dev/null || die "$PYTHON not found on PATH"
  local root session
  root=$(mktemp -d "${PREFIX}XXXXXX")
  ACTIVE_ROOT="$root"
  ACTIVE_CORE_STARTED=0
  trap 'cleanup_failed_up' ERR INT TERM HUP
  session="sigo-accept-${root#"$PREFIX"}"
  mkdir -m 700 "$root/herdr-core"
  # Place HC_SOCKET at herdr-core/<session>.sock so both explicit connections and desktop local discovery work.
  cat > "$root/env.sh" <<EOF
export HOME="$root"
export HC_SESSION="$session"
export HC_SOCKET="$root/herdr-core/$session.sock"
export XDG_RUNTIME_DIR="$root"
export XDG_CONFIG_HOME="$root"
export XDG_STATE_HOME="$root"
export XDG_DATA_HOME="$root"
export XDG_CACHE_HOME="$root"
export SIGO_STATE_DIR="$root/sigo-state"
EOF
  load "$root"
  cd "$(repo_root)"
  ACTIVE_CORE_STARTED=1
  hc server start >&2
  hc server status --json > "$root/core-status.json"
  write_metadata "$root" "$session" "$PPID" "$root/core-status.json"
  hc run --bg --no-parent --no-notify --name acceptance-probe \
    python3 docs/prototypes/dual-viewer/probe.py "$root/probe.sock" > "$root/probe-run.json"
  info "core: $HC_SOCKET"
  info "probe: $(cat "$root/probe-run.json")"
  trap - ERR INT TERM HUP
  ACTIVE_ROOT=""
  ACTIVE_CORE_STARTED=0
  printf '%s\n' "$root"
}

stop_recorded_desktop() {
  local root="$1"
  local pid start_time current_start command
  pid=$(cat "$root/desktop.pid" 2>/dev/null || true)
  if [ -z "$pid" ]; then pid=$(metadata_value "$root" "desktop.pid"); fi
  [ -n "$pid" ] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  start_time=$(cat "$root/desktop.lstart" 2>/dev/null || true)
  if [ -z "$start_time" ]; then start_time=$(metadata_value "$root" "desktop.startTime"); fi
  current_start=$(process_start_time "$pid")
  command=$(ps -o command= -p "$pid" 2>/dev/null || true)
  if [ -n "$start_time" ] && [ "$current_start" != "$start_time" ]; then return 0; fi
  case "$command" in *"scripts/nsh-cli.mjs run"*) ;; *) return 0 ;; esac
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  if ! wait_for_exit "$pid" 50; then
    kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    wait_for_exit "$pid" 20 || true
  fi
  # Reap any remaining member of the process group created for this Desktop instance.
  if kill -0 -- "-$pid" 2>/dev/null; then
    kill -KILL -- "-$pid" 2>/dev/null || true
  fi
}

stop_recorded_host_daemon() {
  local root="$1"
  local state_dir="$root/sigo-state"
  local lock_file="$state_dir/instance.lock"
  local canonical_state_dir pid lsof_output
  [ -f "$lock_file" ] || return 0
  pid=$("$PYTHON" - "$lock_file" <<'PY' 2>/dev/null || true
import sqlite3
import sys

try:
    connection = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True, timeout=0.2)
    row = connection.execute("SELECT pid FROM holder LIMIT 1").fetchone()
    connection.close()
except Exception:
    raise SystemExit(0)
if row and isinstance(row[0], int):
    print(row[0])
PY
)
  [ -n "$pid" ] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  if command -v lsof >/dev/null 2>&1; then
    canonical_state_dir=$(cd "$state_dir" 2>/dev/null && pwd -P || printf '%s' "$state_dir")
    lsof_output=$(lsof -p "$pid" 2>/dev/null || true)
    if ! printf '%s\n' "$lsof_output" | grep -qF "$canonical_state_dir/" &&
      ! printf '%s\n' "$lsof_output" | grep -qF "$state_dir/"; then
      return 0
    fi
  else
    case "$(ps -o command= -p "$pid" 2>/dev/null || true)" in *daemon*) ;; *) return 0 ;; esac
  fi
  kill -TERM "$pid" 2>/dev/null || true
  if ! wait_for_exit "$pid" 30; then
    kill -KILL "$pid" 2>/dev/null || true
    wait_for_exit "$pid" 20 || true
  fi
}

cmd_desktop() {
  local root="${1:-}" pid start_time
  load "$root"
  local desktop
  desktop="$(repo_root)/apps/desktop"
  (
    unset HC_SOCKET # Drop explicit socket to verify local discovery
    cd "$desktop"
    SIGO_DEV_USER_DATA="$root/desktop" nohup "$PYTHON" -c \
      'import os, sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' \
      node scripts/nsh-cli.mjs run > "$root/desktop.log" 2>&1 &
    printf '%s\n' "$!" > "$root/desktop.pid"
  )
  pid=$(cat "$root/desktop.pid")
  start_time=$(process_start_time "$pid")
  printf '%s\n' "$start_time" > "$root/desktop.lstart"
  if ! update_desktop_metadata "$root" "$pid" "$start_time" "$root/desktop.log"; then
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    die "Failed to record Desktop ownership for $root"
  fi
  info "Desktop PID $pid, log $root/desktop.log"
}

cmd_status() {
  local root="${1:-}"
  load "$root"
  "$PYTHON" - "$root" <<'PY'
import json
import os
import sys

root = sys.argv[1]
metadata = {}
try:
    with open(os.path.join(root, "instance.json"), "r", encoding="utf-8") as handle:
        metadata = json.load(handle)
except Exception:
    metadata = {}


def alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError as error:
        return getattr(error, "errno", None) == 1


instance = metadata.get("instanceId") or os.path.basename(root)
owner = metadata.get("ownerPid")
state_dir = metadata.get("stateDirectory") or os.path.join(root, "sigo-state")
print(f"instance {instance}")
print(f"  root {root}")
print(f"  state dir {state_dir}")
if isinstance(owner, int):
    print(f"  owner pid {owner} status {'running' if alive(owner) else 'stopped'}")
core = metadata.get("core") if isinstance(metadata.get("core"), dict) else {}
pid = core.get("pid")
version = core.get("version") or "unknown"
socket = core.get("socket") or os.environ.get("HC_SOCKET", "")
print(
    f"  core isolated pid {pid if pid is not None else 'unknown'} version {version} "
    f"status {'running' if alive(pid) else 'stopped'} socket {socket}"
)
desktop = metadata.get("desktop")
if isinstance(desktop, dict) and isinstance(desktop.get("pid"), int):
    dpid = desktop["pid"]
    print(
        f"  desktop pid {dpid} status {'running' if alive(dpid) else 'stopped'} "
        f"log {desktop.get('log', '')}"
    )
lock_file = os.path.join(state_dir, "instance.lock")
if os.path.exists(lock_file):
    try:
        import sqlite3

        connection = sqlite3.connect(f"file:{lock_file}?mode=ro", uri=True, timeout=0.2)
        row = connection.execute("SELECT pid FROM holder LIMIT 1").fetchone()
        connection.close()
    except Exception:
        row = None
    if row and isinstance(row[0], int):
        holder = row[0]
        version = "unknown"
        try:
            with open(os.path.join(state_dir, "daemon-health.json"), "r", encoding="utf-8") as handle:
                health = json.load(handle)
            if isinstance(health, dict) and isinstance(health.get("version"), str):
                version = health["version"]
        except Exception:
            pass
        print(
            f"  host daemon pid {holder} version {version} "
            f"status {'running' if alive(holder) else 'stopped'} "
            f"socket {os.path.join(state_dir, 'daemon.sock')}"
        )
PY
}

cmd_down() {
  local root="${1:-}"
  load "$root"
  stop_recorded_desktop "$root"
  stop_recorded_host_daemon "$root"

  local core_pid core_start current_start
  core_pid=$(metadata_value "$root" "core.pid")
  core_start=$(metadata_value "$root" "core.startTime")
  hc server stop >&2 || true
  if [ -n "$core_pid" ] && kill -0 "$core_pid" 2>/dev/null; then
    if ! wait_for_exit "$core_pid" 50; then
      current_start=$(process_start_time "$core_pid")
      if [ -z "$core_start" ] || [ "$current_start" = "$core_start" ]; then
        kill -TERM "$core_pid" 2>/dev/null || true
        if ! wait_for_exit "$core_pid" 20; then
          kill -KILL "$core_pid" 2>/dev/null || true
          wait_for_exit "$core_pid" 20 || true
        fi
      fi
    fi
  fi
  rm -rf "$root"
  info "Cleaned up $root"
}

case "${1:-}" in
  up) cmd_up ;;
  desktop) cmd_desktop "${2:-}" ;;
  status) cmd_status "${2:-}" ;;
  down) cmd_down "${2:-}" ;;
  *) die "Usage: isolated-core.sh up | desktop <ROOT> | status <ROOT> | down <ROOT>" ;;
esac
