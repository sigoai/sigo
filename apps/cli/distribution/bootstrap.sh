#!/bin/sh
set -eu

bootstrap_sigo() (
  case "$(uname -s)/$(uname -m)" in
    Darwin/arm64) target=darwin-arm64; expected='@@DARWIN_ARM64@@' ;;
    Darwin/x86_64) target=darwin-x64; expected='@@DARWIN_X64@@' ;;
    Linux/aarch64|Linux/arm64) target=linux-arm64; expected='@@LINUX_ARM64@@' ;;
    Linux/x86_64) target=linux-x64; expected='@@LINUX_X64@@' ;;
    *) printf '%s\n' 'The Sigo Host daemon supports macOS and Linux on arm64 and x64.' >&2; exit 1 ;;
  esac
  case "${HOME:-}" in
    /*) ;;
    *) printf '%s\n' 'Set HOME to an absolute path before installing Sigo.' >&2; exit 1 ;;
  esac
  umask 077
  stage=$(mktemp -d "${TMPDIR:-/tmp}/sigo-install.XXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  runtime="$stage/sigo"
  curl --proto '=https' --fail --silent --show-error --max-time 180 --max-filesize 536870912 \
    --output "$runtime" 'https://updates.sigo.sh/cli/releases/@@VERSION@@/sigo-'"$target"
  if command -v sha256sum >/dev/null 2>&1; then
    digest=$(sha256sum < "$runtime")
  else
    digest=$(shasum -a 256 < "$runtime")
  fi
  if [ "${digest%% *}" != "$expected" ]; then
    printf '%s\n' 'The downloaded Sigo bootstrap did not match this release.' >&2
    exit 1
  fi
  chmod 500 "$runtime"
  "$runtime" update --bootstrap "$@"
)
