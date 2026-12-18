#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041): launch the nsh PoC app. Env: SIGO_POC_PANES, SIGO_POC_WORKLOAD,
# SIGO_POC_WEB_DIR / SIGO_POC_WEB_URL, SIGO_POC_TAB, SIGO_POC_FONT_PT, NSH (nsh CLI path), extra args to nsh run.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
NSH="${NSH:-/private/tmp/claude-501/s/788427695671/scratchpad/ext/nsh-v0.10.0/target/release/nsh}"
export SIGO_POC_DIR="$HERE"
export SIGO_POC_WEB_DIR="${SIGO_POC_WEB_DIR:-$HERE/target/web-harness}"
cd "$HERE"
exec "$NSH" run app --release --target macos "$@"
