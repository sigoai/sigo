#!/usr/bin/env bash
#
# device-lock.sh - Per-device / display directory locks for local automation.
#
# Lock directories live under <git common dir>/device-locks so every worktree on this host shares
# the same ownership records. Each device (UDID or adb serial) has its own lock; Electron display
# capture uses the separate display lock. Acquire a device lock before touching that device, and
# use the display lock only for shared desktop display use.
#
# Usage:
#   TOKEN=$(bash tooling/accept/device-lock.sh acquire <owner> --device <id> \
#     [--pid <pid>] [--hc-terminal <id>] [--command <text>] [--wait <seconds>])
#   TOKEN=$(bash tooling/accept/device-lock.sh acquire <owner> --display \
#     [--pid <pid>] [--hc-terminal <id>] [--command <text>] [--wait <seconds>])
#   bash tooling/accept/device-lock.sh release <token>
#   bash tooling/accept/device-lock.sh status [--device <id> | --display]
#
# acquire prints only the token to stdout. On a busy lock it waits up to --wait seconds (default
# 0), then prints the holder and recovery instructions to stderr and exits 1. It never removes a
# live holder's lock.
set -euo pipefail

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

usage() {
  die "Usage: device-lock.sh acquire <owner> (--device <id> | --display) [--pid <pid>] [--hc-terminal <id>] [--command <text>] [--wait <seconds>] | release <token> | status [--device <id> | --display]"
}

git_common_dir() {
  local common
  if common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null); then
    printf '%s\n' "$common"
    return
  fi
  common=$(git rev-parse --git-common-dir 2>/dev/null) ||
    die "Not inside a git repository; cannot resolve <git common dir>/device-locks"
  case "$common" in
    /*) printf '%s\n' "$common" ;;
    *) (cd "$common" && pwd -P) ;;
  esac
}

lock_root() {
  printf '%s/device-locks\n' "$(git_common_dir)"
}

device_key() {
  local id="$1"
  local safe
  safe=$(printf '%s' "$id" | sed 's/[^A-Za-z0-9._-]/_/g')
  [ -n "$safe" ] || die "--device requires a non-empty device id"
  printf '%s\n' "$safe"
}

device_lock_path() {
  printf '%s/device-%s.lock\n' "$(lock_root)" "$(device_key "$1")"
}

display_lock_path() {
  printf '%s/display.lock\n' "$(lock_root)"
}

read_field() {
  local file="$1" value=""
  if [ -f "$file" ]; then
    IFS= read -r value < "$file" || true
  fi
  printf '%s' "$value"
}

holder_lines() {
  local lock="$1" owner pid terminal host started command token scope
  owner=$(read_field "$lock/owner")
  pid=$(read_field "$lock/pid")
  terminal=$(read_field "$lock/terminal")
  host=$(read_field "$lock/host")
  started=$(read_field "$lock/started")
  command=$(read_field "$lock/command")
  token=$(read_field "$lock/token")
  scope=$(read_field "$lock/scope")
  if [ -z "$owner" ]; then
    printf 'Holder: unknown (metadata is missing or still being written)\n'
    printf 'Recovery: wait briefly and retry; inspect %s. Remove it only after confirming no live holder or device session owns it.\n' "$lock"
    return
  fi
  printf 'Holder: %s' "$owner"
  if [ -n "$scope" ]; then
    printf ' [%s]' "$scope"
  fi
  printf ' (host %s, since %s' "${host:-unknown}" "${started:-unknown}"
  if [ -n "$terminal" ]; then
    printf ', hc terminal %s' "$terminal"
  fi
  if [ -n "$pid" ]; then
    printf ', pid %s' "$pid"
  fi
  printf ')\n'
  if [ -n "$command" ]; then
    printf 'Command: %s\n' "$command"
  fi
  if [ -n "$pid" ]; then
    if kill -0 "$pid" 2>/dev/null; then
      printf 'Recorded pid %s is currently alive (pid numbers can be reused).\n' "$pid"
    else
      printf 'Recorded pid %s is not running; confirm the owning terminal/flow is finished before treating this lock as stale.\n' "$pid"
    fi
  fi
  if [ -n "$terminal" ]; then
    printf 'Recorded hc terminal: %s. Check whether that terminal is still working or owns the device before treating this lock as stale.\n' "$terminal"
  fi
  printf 'Recovery: wait for the holder to finish, use --wait <seconds>, or choose another device scope.\n'
  printf 'Release a stale lock only after confirming the owner is gone: check the recorded hc terminal, the recorded long-lived pid, and any agent-device session/claim. Do not treat a lock as stale from a short-lived shell pid.\n'
  printf 'If the owner is confirmed gone and no agent-device session still owns the device, release it with:\n'
  if [ -n "$token" ]; then
    printf '  bash tooling/accept/device-lock.sh release %s\n' "$token"
  else
    printf '  inspect and remove %s only after confirming no live holder owns it\n' "$lock"
  fi
  printf 'Never use agent-device device release --stale for a live owner.\n'
}

new_token() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr '[:upper:]' '[:lower:]'
  else
    printf '%s-%s-%s\n' "$(date +%s)" "$$" "${RANDOM:-0}"
  fi
}

parse_wait_seconds() {
  local raw="$1"
  case "$raw" in
    ''|*[!0-9]*) die "--wait requires a non-negative integer number of seconds" ;;
  esac
  printf '%s\n' "$((10#$raw))"
}

acquire_lock() {
  local owner="$1" lock="$2" scope="$3" pid="$4" terminal="$5" command="$6" wait_seconds="$7"
  local token root deadline now
  [ -n "$owner" ] || die "acquire requires an owner label"
  root=$(lock_root)
  mkdir -p "$root" || die "Could not create device-lock directory $root"
  deadline=0
  if [ "$wait_seconds" -gt 0 ]; then
    deadline=$(( $(date +%s) + wait_seconds ))
  fi
  while ! mkdir "$lock" 2>/dev/null; do
    if [ ! -d "$lock" ]; then
      die "Could not create device lock at $lock (check the parent directory permissions)"
    fi
    if [ "$wait_seconds" -le 0 ]; then
      {
        printf 'Device lock busy: %s\n' "$lock"
        holder_lines "$lock"
      } >&2
      return 1
    fi
    now=$(date +%s)
    if [ "$now" -ge "$deadline" ]; then
      {
        printf 'Device lock busy after waiting %s seconds: %s\n' "$wait_seconds" "$lock"
        holder_lines "$lock"
      } >&2
      return 1
    fi
    sleep 1
  done
  token=$(new_token)
  printf '%s\n' "$token" > "$lock/token"
  printf '%s\n' "$owner" > "$lock/owner"
  printf '%s\n' "$scope" > "$lock/scope"
  printf '%s\n' "$(hostname)" > "$lock/host"
  printf '%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$lock/started"
  if [ -n "$pid" ]; then printf '%s\n' "$pid" > "$lock/pid"; fi
  if [ -n "$terminal" ]; then printf '%s\n' "$terminal" > "$lock/terminal"; fi
  if [ -n "$command" ]; then printf '%s\n' "$command" > "$lock/command"; fi
  printf '%s\n' "$token"
}

release_lock_dir() {
  local lock="$1" token="$2" current entry base
  current=$(read_field "$lock/token")
  if [ -z "$current" ] || [ "$current" != "$token" ]; then
    {
      printf 'Refusing to release device lock %s: token does not match.\n' "$lock"
      holder_lines "$lock"
    } >&2
    return 1
  fi
  for entry in "$lock"/* "$lock"/.[!.]* "$lock"/..?*; do
    [ -e "$entry" ] || continue
    base=$(basename "$entry")
    case "$base" in
      token | owner | pid | terminal | host | started | command | scope) ;;
      *)
        die "Refusing to release $lock: unexpected entry $base; inspect and remove it manually"
        ;;
    esac
  done
  rm -f "$lock/token" "$lock/owner" "$lock/pid" "$lock/terminal" "$lock/host" "$lock/started" "$lock/command" "$lock/scope"
  rmdir "$lock" || die "Could not remove $lock; inspect and clean it up manually"
}

cmd_acquire() {
  local owner="${1:-}" scope="" device="" pid="" terminal="" command="" wait_seconds=0
  [ -n "$owner" ] || usage
  shift || true
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --device)
        [ "$#" -ge 2 ] || die "--device requires a device id"
        [ -z "$scope" ] || die "Specify exactly one of --device or --display"
        scope="device:$2"
        device="$2"
        shift 2
        ;;
      --display)
        [ -z "$scope" ] || die "Specify exactly one of --device or --display"
        scope="display"
        shift
        ;;
      --pid)
        [ "$#" -ge 2 ] || die "--pid requires a value"
        pid="$2"
        shift 2
        ;;
      --hc-terminal)
        [ "$#" -ge 2 ] || die "--hc-terminal requires a terminal id"
        terminal="$2"
        shift 2
        ;;
      --command)
        [ "$#" -ge 2 ] || die "--command requires a value"
        command="$2"
        shift 2
        ;;
      --wait)
        [ "$#" -ge 2 ] || die "--wait requires seconds"
        wait_seconds=$(parse_wait_seconds "$2")
        shift 2
        ;;
      *) usage ;;
    esac
  done
  [ -n "$scope" ] || usage
  if [ -n "$device" ]; then
    acquire_lock "$owner" "$(device_lock_path "$device")" "device $device" "$pid" "$terminal" "$command" "$wait_seconds"
  else
    acquire_lock "$owner" "$(display_lock_path)" "display" "$pid" "$terminal" "$command" "$wait_seconds"
  fi
}

cmd_release() {
  local token="${1:-}" root lock current released=0 found=0
  [ "$#" -eq 1 ] || usage
  [ -n "$token" ] || usage
  root=$(lock_root)
  if [ ! -d "$root" ]; then
    printf 'Device lock already free: %s\n' "$root" >&2
    return 0
  fi
  for lock in "$root"/*.lock; do
    [ -d "$lock" ] || continue
    found=1
    current=$(read_field "$lock/token")
    if [ -n "$current" ] && [ "$current" = "$token" ]; then
      release_lock_dir "$lock" "$token" || return 1
      released=1
    fi
  done
  if [ "$released" -eq 0 ]; then
    if [ "$found" -eq 0 ]; then
      printf 'Device lock already free: %s\n' "$root" >&2
      return 0
    fi
    printf 'Refusing to release device lock: token does not match any held lock under %s.\n' "$root" >&2
    for lock in "$root"/*.lock; do
      [ -d "$lock" ] || continue
      printf 'Held lock: %s\n' "$lock"
      holder_lines "$lock"
    done
    return 1
  fi
}

cmd_status_scope() {
  local label="$1" lock="$2"
  if [ ! -d "$lock" ]; then
    printf 'Device lock: free (%s)\n' "$lock"
    return 0
  fi
  printf 'Device lock: busy (%s)\n' "$lock"
  holder_lines "$lock"
  return 1
}

cmd_status() {
  local scope="" device="" root lock found=0 busy=0
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --device)
        [ "$#" -ge 2 ] || die "--device requires a device id"
        [ -z "$scope" ] || die "Specify at most one of --device or --display"
        scope="device"
        device="$2"
        shift 2
        ;;
      --display)
        [ -z "$scope" ] || die "Specify at most one of --device or --display"
        scope="display"
        shift
        ;;
      *) usage ;;
    esac
  done
  if [ "$scope" = "device" ]; then
    cmd_status_scope "device $device" "$(device_lock_path "$device")"
    return
  fi
  if [ "$scope" = "display" ]; then
    cmd_status_scope "display" "$(display_lock_path)"
    return
  fi
  root=$(lock_root)
  if [ ! -d "$root" ]; then
    printf 'Device locks: all free (%s)\n' "$root"
    return 0
  fi
  for lock in "$root"/*.lock; do
    [ -d "$lock" ] || continue
    found=1
    busy=1
    printf 'Device lock: busy (%s)\n' "$lock"
    holder_lines "$lock"
  done
  if [ "$found" -eq 0 ]; then
    printf 'Device locks: all free (%s)\n' "$root"
    return 0
  fi
  return "$busy"
}

case "${1:-}" in
  acquire)
    shift
    cmd_acquire "$@"
    ;;
  release)
    shift
    cmd_release "$@"
    ;;
  status)
    shift
    cmd_status "$@"
    ;;
  *) usage ;;
esac
