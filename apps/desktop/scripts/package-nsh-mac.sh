#!/usr/bin/env bash
# Builds and signs Sigo's Apple Silicon macOS Desktop app in one go: build-nsh-mac.sh, then
# sign-nsh-mac.sh. The build runs without the signing credentials of this environment (ADR-0106).
set +x
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/../../.." && pwd)

MODE="release"
OUT_DIR=""
SIGNED="${SIGO_DESKTOP_SIGNED:-false}"
BUILD_ARGS=()
SIGN_ARGS=()

usage() {
  cat >&2 <<'EOF'
Usage: bash apps/desktop/scripts/package-nsh-mac.sh \
  --version <X.Y.Z> \
  --daemon <path-to-arm64-sigo-binary> \
  [--web-dist <path-to-apps-web-dist>] \
  [--out <output-dir>] \
  [--mode release|automation] \
  [--signed true|false] \
  [--sign-identity "<Developer ID Application: ...>"] \
  [--dmg]
EOF
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) BUILD_ARGS+=("$1" "${2:-}"); SIGN_ARGS+=("$1" "${2:-}"); shift 2 ;;
    --daemon|--web-dist) BUILD_ARGS+=("$1" "${2:-}"); shift 2 ;;
    --sign-identity) SIGN_ARGS+=("$1" "${2:-}"); shift 2 ;;
    --dmg) SIGN_ARGS+=("$1"); shift ;;
    --out) OUT_DIR=${2:-}; shift 2 ;;
    --mode) MODE=${2:-}; shift 2 ;;
    --signed) SIGNED=${2:-}; shift 2 ;;
    -h|--help) usage ;;
    *) echo "Unknown argument: $1" >&2; usage ;;
  esac
done

SHARED_ARGS=(--mode "$MODE" --signed "$SIGNED" --out "${OUT_DIR:-$REPO_ROOT/.scratch/desktop-nsh-package/$MODE}")

env -u CSC_LINK -u CSC_KEY_PASSWORD -u APPLE_API_KEY -u APPLE_API_KEY_BASE64 \
  bash "$SCRIPT_DIR/build-nsh-mac.sh" "${SHARED_ARGS[@]}" ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"}
bash "$SCRIPT_DIR/sign-nsh-mac.sh" "${SHARED_ARGS[@]}" ${SIGN_ARGS[@]+"${SIGN_ARGS[@]}"}
