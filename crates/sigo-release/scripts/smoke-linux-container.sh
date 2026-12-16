#!/usr/bin/env bash
# Smoke-tests a statically linked Linux musl Sigo release archive inside minimal containers
# (Alpine without glibc and Debian slim without libsecret/D-Bus) per ADR-0072.
set -euo pipefail

archive=${1:?Provide the path to the Linux release archive (.tar.gz)}
arch=${2:?Provide the expected Linux architecture (arm64 or x64)}

test -f "$archive"
case "$arch" in
  arm64) expected_machine="ARM aarch64" ;;
  x64) expected_machine="x86-64" ;;
  *)
    echo "Unsupported Linux architecture: $arch" >&2
    exit 1
    ;;
esac

stage=$(mktemp -d "${TMPDIR:-/tmp}/sigo-linux-smoke.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT

tar -xzf "$archive" -C "$stage"
test -x "$stage/sigo"
test -f "$stage/web/index.html"

file_desc=$(file "$stage/sigo")
printf 'Binary inspection: %s\n' "$file_desc"
grep -q "$expected_machine" <<< "$file_desc"
if ! grep -qE 'statically linked|static-pie linked' <<< "$file_desc"; then
  echo "Expected statically linked musl executable, got: $file_desc" >&2
  exit 1
fi

if command -v ldd >/dev/null 2>&1; then
  ldd_out=$(ldd "$stage/sigo" 2>&1 || true)
  if grep -qE 'libc\.so|libsecret|libdbus' <<< "$ldd_out"; then
    echo "Unexpected dynamic library dependency found:" >&2
    printf '%s\n' "$ldd_out" >&2
    exit 1
  fi
fi

# Run the unpacked archive directly inside minimal containers with no glibc (Alpine) and
# no libsecret / D-Bus (both Alpine and Debian slim).
for image in alpine:3.21 debian:bookworm-slim; do
  printf '=== Container smoke test (%s) ===\n' "$image"
  docker run --rm -v "$archive:/release.tar.gz:ro" "$image" sh -eu -c '
    mkdir -p /tmp/release /tmp/home /tmp/state
    chmod 0700 /tmp/state
    tar -xzf /release.tar.gz -C /tmp/release
    test -x /tmp/release/sigo
    test -f /tmp/release/web/index.html

    export HOME=/tmp/home
    export SIGO_STATE_DIR=/tmp/state
    unset DBUS_SESSION_BUS_ADDRESS || true

    /tmp/release/sigo --help >/dev/null
    /tmp/release/sigo version --json | grep -q "\"type\":\"version\""
    /tmp/release/sigo completion bash | grep -q "__complete bash"
    /tmp/release/sigo status --json | grep -q "\"type\":\"status\""

    # Missing libsecret/D-Bus must fall back cleanly to owner-only file storage (exit 3 = sign_in_required).
    set +e
    whoami_out=$(/tmp/release/sigo whoami --json 2>&1)
    whoami_code=$?
    set -e
    if [ "$whoami_code" -ne 3 ]; then
      echo "Expected exit code 3 (sign_in_required) without libsecret, got $whoami_code: $whoami_out" >&2
      exit 1
    fi
    printf "%s" "$whoami_out" | grep -q "\"code\":\"sign_in_required\""

    # Smoke-test daemon startup, owner-only tracing log creation, and clean SIGTERM shutdown.
    HC_SOCKET=/tmp/state/missing-core.sock SIGO_LOG=info /tmp/release/sigo daemon run >/tmp/daemon.out 2>/tmp/daemon.err &
    dpid=$!
    ready=0
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
      if grep -q "Listening at http://127.0.0.1:" /tmp/daemon.out 2>/dev/null; then
        ready=1
        break
      fi
      sleep 0.25
    done
    if [ "$ready" -ne 1 ]; then
      echo "Daemon failed to become ready in container:" >&2
      cat /tmp/daemon.out /tmp/daemon.err >&2 || true
      kill "$dpid" 2>/dev/null || true
      exit 1
    fi
    kill -TERM "$dpid"
    wait "$dpid" || true

    test -f /tmp/state/logs/daemon.log
    grep -q "Host daemon started" /tmp/state/logs/daemon.log
    /tmp/release/sigo daemon logs --json | grep -q "Host daemon started"
  '
done
