#!/usr/bin/env bash
# Builds Sigo.app for Apple Silicon macOS from this checkout, with the arm64 Host daemon and the Web
# bundle inside, and signs nothing (ADR-0087 sections 1 & 7, ADR-0106). sign-nsh-mac.sh does the rest.
#
# It runs the build scripts of every dependency, so it refuses to start next to a signing credential.
# `--signed true` compiles in that the release will be signed: such an app runs only a signed daemon.
#
# Never produces `.nshpkg` OTA updates and never builds Intel (`x86_64`), Linux, or Windows targets.
set +x
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
APP_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
REPO_ROOT=$(cd "$APP_DIR/../.." && pwd)

for credential in CSC_LINK CSC_KEY_PASSWORD APPLE_API_KEY APPLE_API_KEY_BASE64; do
  if [[ -n "${!credential:-}" ]]; then
    echo "Refusing to compile with $credential in the environment (ADR-0106)." >&2
    exit 1
  fi
done

VERSION=""
OUT_DIR=""
DAEMON_BIN=""
WEB_DIST_DIR=""
MODE="release"
SIGNED="false"

usage() {
  cat >&2 <<'EOF'
Usage: bash apps/desktop/scripts/build-nsh-mac.sh \
  --version <X.Y.Z> \
  --daemon <path-to-arm64-sigo-binary> \
  --out <output-dir> \
  [--web-dist <path-to-apps-web-dist>] \
  [--mode release|automation] \
  [--signed true|false]
EOF
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION=${2:-}; shift 2 ;;
    --daemon) DAEMON_BIN=${2:-}; shift 2 ;;
    --web-dist) WEB_DIST_DIR=${2:-}; shift 2 ;;
    --out) OUT_DIR=${2:-}; shift 2 ;;
    --mode) MODE=${2:-}; shift 2 ;;
    --signed) SIGNED=${2:-}; shift 2 ;;
    -h|--help) usage ;;
    *) echo "Unknown argument: $1" >&2; usage ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "Sigo NSH Desktop targets Apple Silicon macOS (arm64) only (got $(uname -s)/$(uname -m))." >&2
  exit 1
fi

if [[ ! "$VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ || "$VERSION" == "0.0.0" ]]; then
  echo "Provide a valid three-part semver --version (e.g. 0.1.0), got: $VERSION" >&2
  exit 1
fi

if [[ "$MODE" != "release" && "$MODE" != "automation" ]]; then
  echo "--mode must be release or automation, got: $MODE" >&2
  exit 1
fi

if [[ "$SIGNED" != "true" && "$SIGNED" != "false" ]]; then
  echo "--signed must be true or false, got: $SIGNED" >&2
  exit 1
fi

if [[ -z "$DAEMON_BIN" || ! -f "$DAEMON_BIN" || ! -x "$DAEMON_BIN" ]]; then
  echo "Missing executable arm64 Host daemon binary (--daemon): $DAEMON_BIN" >&2
  exit 1
fi

# Enforce arm64-only and ADR-0072 startup linkage invariants on the Host daemon binary.
daemon_archs=$(lipo -archs "$DAEMON_BIN")
if [[ "$daemon_archs" != "arm64" ]]; then
  echo "Host daemon must be arm64 only, got: $daemon_archs" >&2
  exit 1
fi
daemon_libs=$(otool -L "$DAEMON_BIN")
if grep -qE 'Security\.framework|CoreFoundation\.framework' <<< "$daemon_libs"; then
  echo "Refusing to bundle Host daemon linking Security.framework or CoreFoundation.framework." >&2
  printf '%s\n' "$daemon_libs" >&2
  exit 1
fi

if [[ -z "$OUT_DIR" ]]; then
  echo "Provide the output directory with --out." >&2
  exit 1
fi
mkdir -p "$OUT_DIR"
OUT_DIR=$(cd "$OUT_DIR" && pwd)

umask 077
STAGE_APP="$APP_DIR/.nsh/package-stage-$MODE-$$"
trap 'rm -rf -- "$STAGE_APP"' EXIT

# 1. Stage apps/desktop inside apps/desktop/.nsh/ so workspace node_modules (@sigo/*) resolve cleanly.
rm -rf -- "$STAGE_APP"
mkdir -p "$STAGE_APP"
cp "$APP_DIR/App.tsx" "$STAGE_APP/App.tsx"
cp "$APP_DIR/theme.json" "$STAGE_APP/theme.json"
cp -R "$APP_DIR/assets" "$STAGE_APP/assets"
cp -R "$APP_DIR/src" "$STAGE_APP/src"
cp -R "$APP_DIR/types" "$STAGE_APP/types"

node --input-type=module - "$SCRIPT_DIR/nsh-cli.mjs" "$APP_DIR" "$STAGE_APP/nsh.json" "$VERSION" "$MODE" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [cliPath, appDir, dstPath, version, mode] = process.argv.slice(2);
const { automationNshConfig } = await import(cliPath);
const release = JSON.parse(readFileSync(join(appDir, "nsh.json"), "utf8"));
// The release keeps sigo-native under "rust" (ADR-0097), as an absolute path because the staged
// app lives elsewhere; only the automation build moves it to "dependencies" for its feature.
const config =
  mode === "automation"
    ? automationNshConfig(release, appDir)
    : { ...release, rust: resolve(appDir, release.rust) };
config.version = version;
// Ensure no OTA `.nshpkg` package roots are ever enabled (ADR-0087 section 7).
if (config.updater && typeof config.updater === "object") {
  delete config.updater.packages;
}
writeFileSync(dstPath, `${JSON.stringify(config, null, 2)}\n`);
JS

# 2. Run `nsh package --target macos --arch arm64` unsigned, because sign-nsh-mac.sh signs. The
#    wrapper seeds the staged workspace with the committed apps/desktop/Cargo.lock (ADR-0097).
#    SIGO_DESKTOP_SIGNED is compiled into the app: a signed release verifies its bundled runtime.
rm -rf -- "$OUT_DIR/Sigo.app" "$OUT_DIR"/Sigo-*.tar.gz "$OUT_DIR"/Sigo-*.tar.gz.sha256 "$OUT_DIR"/Sigo-*.dmg "$OUT_DIR"/*.nshpkg
SIGO_DESKTOP_SIGNED="$SIGNED" SIGO_DESKTOP_RELEASE_VERSION="$VERSION" node "$SCRIPT_DIR/nsh-cli.mjs" in "$STAGE_APP" \
  package --target macos --arch arm64 --app-version "$VERSION" --out "$OUT_DIR" "$STAGE_APP"

APP_BUNDLE="$OUT_DIR/Sigo.app"
if [[ ! -d "$APP_BUNDLE" || ! -x "$APP_BUNDLE/Contents/MacOS/Sigo" ]]; then
  echo "nsh package did not produce $APP_BUNDLE/Contents/MacOS/Sigo" >&2
  exit 1
fi

app_archs=$(lipo -archs "$APP_BUNDLE/Contents/MacOS/Sigo")
if [[ "$app_archs" != "arm64" ]]; then
  echo "Packaged Sigo.app must be arm64 only, got: $app_archs" >&2
  exit 1
fi

# 3. Inject compiled arm64 Host daemon binary into Contents/Resources/host-daemon/sigo.
DAEMON_DIR="$APP_BUNDLE/Contents/Resources/host-daemon"
DAEMON_DEST="$DAEMON_DIR/sigo"
mkdir -p "$DAEMON_DIR"
cp "$DAEMON_BIN" "$DAEMON_DEST"
chmod 0755 "$DAEMON_DEST"

# 3b. Build apps/web without the Web workbench (unless --web-dist was explicitly provided) and bundle into
#     Contents/Resources/web-dist/ for offline sigo-app://web/ WKURLSchemeHandler serving (SIGO-1061).
if [[ -z "$WEB_DIST_DIR" ]]; then
  (cd "$REPO_ROOT" && pnpm exec turbo run build:desktop --filter=@sigo/web)
  WEB_DIST_DIR="$REPO_ROOT/apps/web/dist-desktop"
fi
if [[ ! -s "$WEB_DIST_DIR/index.html" ]]; then
  echo "Missing built Web bundle index.html: $WEB_DIST_DIR/index.html" >&2
  exit 1
fi
WEB_DIST_DEST="$APP_BUNDLE/Contents/Resources/web-dist"
rm -rf -- "$WEB_DIST_DEST"
mkdir -p "$WEB_DIST_DEST"
ditto "$WEB_DIST_DIR" "$WEB_DIST_DEST"
node "$REPO_ROOT/apps/desktop/scripts/check-no-web-workbench.mjs" "$APP_BUNDLE"

# Remove extended attributes / quarantine flags that break codesign or notarization.
/usr/bin/xattr -cr "$APP_BUNDLE"

echo "Built unsigned Apple Silicon NSH Desktop app ($MODE, signed=$SIGNED): $APP_BUNDLE"
