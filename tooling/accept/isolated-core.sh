#!/usr/bin/env bash
#
# isolated-core.sh - Single entry point for an isolated acceptance core (up / desktop / down).
#
# Usage (from the repository root):
#   ROOT=$(bash tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
#   bash tooling/accept/isolated-core.sh desktop "$ROOT"   # optional: launch desktop workbench using local discovery
#   bash tooling/accept/isolated-core.sh down "$ROOT"      # clean up only this ROOT's desktop, core, and directory
#
# up creates temporary HOME / XDG / SIGO_STATE_DIR, writes vars to $ROOT/env.sh, and starts core and the probe;
# the probe's `hc run` JSON is written to $ROOT/probe-run.json, with sideband socket at $ROOT/probe.sock.
# stdout prints only the ROOT line; logs go to stderr. Exits immediately on any failure, and hc commands
# only run after HC_SOCKET is asserted to reside under this ROOT, never touching the daily core.
set -euo pipefail

PREFIX=/tmp/sigo-accept.

die() { printf '错误: %s\n' "$*" >&2; exit 1; }
info() { printf '%s\n' "$*" >&2; }

# Clear variables inherited from a herdr terminal or daily shell that could redirect hc elsewhere.
scrub() {
  unset HC_SOCKET HC_SESSION HC_TERMINAL_SOCKET HC_TERMINAL_ID HC_SCOPE \
    SIGO_WEB_ORIGIN SIGO_CORE_SOCKETS || true
}

# Load variables for ROOT and assert that HC_SOCKET belongs to this ROOT.
load() {
  local root="$1"
  case "$root" in "$PREFIX"*) ;; *) die "ROOT 必须是 ${PREFIX}*：'$root'" ;; esac
  [ -f "$root/env.sh" ] || die "缺少 $root/env.sh"
  scrub
  # shellcheck disable=SC1091
  . "$root/env.sh"
  case "${HC_SOCKET:-}" in "$root"/*) ;; *) die "HC_SOCKET 不在 $root 下：'${HC_SOCKET:-}'" ;; esac
}

repo_root() { git rev-parse --show-toplevel; }

cmd_up() {
  command -v hc >/dev/null || die "找不到 hc"
  local root session
  root=$(mktemp -d "${PREFIX}XXXXXX")
  session="sigo-accept-$(date +%s)"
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
  hc server start >&2
  hc run --bg --no-parent --no-notify --name acceptance-probe \
    python3 docs/prototypes/dual-viewer/probe.py "$root/probe.sock" > "$root/probe-run.json"
  info "core: $HC_SOCKET"
  info "探针: $(cat "$root/probe-run.json")"
  printf '%s\n' "$root"
}

cmd_desktop() {
  local root="${1:-}"
  load "$root"
  local desktop
  desktop="$(repo_root)/apps/desktop-electron"
  [ -f "$desktop/dist/main.js" ] || die "先在仓库根目录跑 pnpm build"
  # Fresh worktrees lack the Electron runtime; the first require downloads it.
  (cd "$desktop" && node -p "require('electron')" >/dev/null)
  (
    unset HC_SOCKET # Drop explicit socket to verify local discovery
    cd "$desktop"
    nohup ./node_modules/.bin/electron . --user-data-dir="$root/electron" \
      > "$root/desktop.log" 2>&1 &
    printf '%s\n' "$!" > "$root/desktop.pid"
  )
  info "桌面 PID $(cat "$root/desktop.pid")，日志 $root/desktop.log"
}

cmd_down() {
  local root="${1:-}"
  load "$root"
  local pid
  for pid in $(cat "$root/desktop.pid" 2>/dev/null) $(pgrep -f "user-data-dir=$root/electron" || true); do
    if ps -o command= -p "$pid" 2>/dev/null | grep -qF "$root"; then kill "$pid" 2>/dev/null || true; fi
  done
  hc server stop >&2 || true
  rm -rf "$root"
  info "已清理 $root"
}

case "${1:-}" in
  up) cmd_up ;;
  desktop) cmd_desktop "${2:-}" ;;
  down) cmd_down "${2:-}" ;;
  *) die "用法：isolated-core.sh up | desktop <ROOT> | down <ROOT>" ;;
esac
