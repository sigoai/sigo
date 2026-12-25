#!/usr/bin/env bash
# Builds, injects the bundled arm64 Host daemon, signs inside-out with Hardened Runtime,
# optionally notarizes and staples, and produces the complete-app update archive for Sigo's
# native Apple Silicon macOS NSH Desktop app (ADR-0087 sections 1 & 7).
#
# Never produces `.nshpkg` OTA updates and never builds Intel (`x86_64`), Linux, or Windows targets.
set +x
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
APP_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
REPO_ROOT=$(cd "$APP_DIR/../.." && pwd)

VERSION=""
OUT_DIR=""
DAEMON_BIN=""
WEB_DIST_DIR=""
MODE="release"
CREATE_DMG="false"
SIGNED="${SIGO_DESKTOP_SIGNED:-false}"
SIGN_IDENTITY="${SIGO_MAC_SIGN_IDENTITY:-}"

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
    --version) VERSION=${2:-}; shift 2 ;;
    --daemon) DAEMON_BIN=${2:-}; shift 2 ;;
    --web-dist) WEB_DIST_DIR=${2:-}; shift 2 ;;
    --out) OUT_DIR=${2:-}; shift 2 ;;
    --mode) MODE=${2:-}; shift 2 ;;
    --signed) SIGNED=${2:-}; shift 2 ;;
    --sign-identity) SIGN_IDENTITY=${2:-}; shift 2 ;;
    --dmg) CREATE_DMG="true"; shift ;;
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
  echo "--signed / SIGO_DESKTOP_SIGNED must be true or false, got: $SIGNED" >&2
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
  OUT_DIR="$REPO_ROOT/.scratch/desktop-nsh-package/$MODE"
fi
mkdir -p "$OUT_DIR"
OUT_DIR=$(cd "$OUT_DIR" && pwd)

umask 077
WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sigo-nsh-package.XXXXXX")
STAGE_APP="$APP_DIR/.nsh/package-stage-$MODE-$$"
KEYCHAIN="$WORK_DIR/signing.keychain-db"
PREVIOUS_KEYCHAINS=()
SEARCH_LIST_CHANGED="false"
NOTARY_API_KEY_FILE=""

cleanup() {
  if [[ "$SEARCH_LIST_CHANGED" == "true" ]]; then
    security list-keychains -d user -s ${PREVIOUS_KEYCHAINS[@]+"${PREVIOUS_KEYCHAINS[@]}"} || true
  fi
  if [[ -f "$KEYCHAIN" ]]; then
    security delete-keychain "$KEYCHAIN" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$WORK_DIR" "$STAGE_APP"
}
trap cleanup EXIT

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

# 2. Run `nsh package --target macos --arch arm64` unsigned so the pipeline controls daemon
#    injection, inside-out codesigning, notarization, stapling, and post-staple archiving. The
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

# 4. Prepare signing identity & optional ephemeral keychain (Developer ID vs ad-hoc local mode).
CODESIGN_KEYCHAIN_ARGS=()
CODESIGN_TIMESTAMP_ARGS=(--timestamp=none)
EFFECTIVE_IDENTITY="-"

if [[ "$SIGNED" == "true" ]]; then
  : "${APPLE_API_KEY_ID:?Missing App Store Connect API key ID}"
  : "${APPLE_API_ISSUER:?Missing App Store Connect API issuer ID}"
  if [[ -n "${APPLE_API_KEY:-}" && -f "${APPLE_API_KEY}" ]]; then
    NOTARY_API_KEY_FILE="$APPLE_API_KEY"
  else
    : "${APPLE_API_KEY_BASE64:?Missing App Store Connect API private key (APPLE_API_KEY_BASE64 or APPLE_API_KEY)}"
    NOTARY_API_KEY_FILE="$WORK_DIR/notary-api.p8"
    printf '%s' "$APPLE_API_KEY_BASE64" | base64 -D -o "$NOTARY_API_KEY_FILE"
    unset APPLE_API_KEY_BASE64
  fi

  if [[ -z "$SIGN_IDENTITY" ]]; then
    : "${CSC_LINK:?Missing base64 Developer ID Application certificate (CSC_LINK)}"
    : "${CSC_KEY_PASSWORD:?Missing Developer ID Application certificate password (CSC_KEY_PASSWORD)}"

    keychains=$(security list-keychains -d user)
    while IFS= read -r path; do
      [[ -z "$path" ]] || PREVIOUS_KEYCHAINS+=("$path")
    done < <(printf '%s\n' "$keychains" | sed -E 's/^[[:space:]]*"//; s/"$//')

    cert_file="$WORK_DIR/developer-id.p12"
    printf '%s' "$CSC_LINK" | base64 -D -o "$cert_file"
    unset CSC_LINK

    kc_password=$(openssl rand -hex 24)
    security create-keychain -p "$kc_password" "$KEYCHAIN" >/dev/null
    security unlock-keychain -p "$kc_password" "$KEYCHAIN" >/dev/null
    SEARCH_LIST_CHANGED="true"
    security list-keychains -d user -s "$KEYCHAIN" ${PREVIOUS_KEYCHAINS[@]+"${PREVIOUS_KEYCHAINS[@]}"}
    security import "$cert_file" -k "$KEYCHAIN" -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign >/dev/null
    security set-key-partition-list -S apple-tool:,apple: -s -k "$kc_password" "$KEYCHAIN" >/dev/null
    unset CSC_KEY_PASSWORD kc_password
    rm -f -- "$cert_file"

    SIGN_IDENTITY=$(security find-identity -v -p codesigning "$KEYCHAIN" |
      awk '/"Developer ID Application:/ { print $2; count++ } END { if (count != 1) exit 1 }') || {
      echo "Expected exactly one valid Developer ID Application identity in signing keychain." >&2
      exit 1
    }
    CODESIGN_KEYCHAIN_ARGS=(--keychain "$KEYCHAIN")
  fi

  EFFECTIVE_IDENTITY="$SIGN_IDENTITY"
  CODESIGN_TIMESTAMP_ARGS=(--timestamp)
fi

sign_item() {
  local target=$1
  shift
  codesign --force --sign "$EFFECTIVE_IDENTITY" \
    ${CODESIGN_KEYCHAIN_ARGS[@]+"${CODESIGN_KEYCHAIN_ARGS[@]}"} \
    --options runtime \
    "${CODESIGN_TIMESTAMP_ARGS[@]}" \
    "$@" \
    "$target"
}

# 5. Inside-out codesign:
#    a) Bundled Host daemon binary first (Hardened Runtime, sh.sigo.cli identifier)
sign_item "$DAEMON_DEST" --identifier sh.sigo.cli

#    b) Any embedded dylibs, shared objects, frameworks, or app extensions (deepest first)
if [[ -d "$APP_BUNDLE/Contents/Frameworks" ]]; then
  while IFS= read -r nested; do
    sign_item "$nested"
  done < <(find "$APP_BUNDLE/Contents/Frameworks" \( -name "*.dylib" -o -name "*.so" -o -name "*.framework" \) -depth)
fi
if [[ -d "$APP_BUNDLE/Contents/PlugIns" ]]; then
  while IFS= read -r plugin; do
    sign_item "$plugin"
  done < <(find "$APP_BUNDLE/Contents/PlugIns" -name "*.appex" -depth)
fi

#    c) Outer Sigo.app bundle with Hardened Runtime (and NSH-generated entitlements if present)
ENTITLEMENTS_ARGS=()
if [[ -f "$OUT_DIR/Sigo.entitlements" ]]; then
  ENTITLEMENTS_ARGS=(--entitlements "$OUT_DIR/Sigo.entitlements")
fi
sign_item "$APP_BUNDLE" ${ENTITLEMENTS_ARGS[@]+"${ENTITLEMENTS_ARGS[@]}"}

# 6. Verify deep strict signature before notarization.
codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"

# 7. Notarize and staple Sigo.app when Developer ID signed (BEFORE building update archive!).
if [[ "$SIGNED" == "true" ]]; then
  notary_zip="$WORK_DIR/Sigo-$VERSION-notary.zip"
  ditto -c -k --keepParent "$APP_BUNDLE" "$notary_zip"
  if ! xcrun notarytool submit "$notary_zip" \
    --key "$NOTARY_API_KEY_FILE" \
    --key-id "$APPLE_API_KEY_ID" \
    --issuer "$APPLE_API_ISSUER" \
    --wait --output-format json > "$WORK_DIR/notarization.json"; then
    echo "macOS NSH app notarization submission failed." >&2
    jq -r '.id // empty' "$WORK_DIR/notarization.json" >&2 || true
    exit 1
  fi
  jq -e '.status == "Accepted"' "$WORK_DIR/notarization.json" >/dev/null
  xcrun stapler staple "$APP_BUNDLE"
  xcrun stapler validate "$APP_BUNDLE"
  spctl --assess --type execute --verbose=4 "$APP_BUNDLE"
  codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"
fi

# 8. Build the complete-app update archive ONLY AFTER stapling and verification (zero .nshpkg).
UPDATE_ARCHIVE="$OUT_DIR/Sigo-$VERSION-macos-aarch64.tar.gz"
COPYFILE_DISABLE=1 tar -czf "$UPDATE_ARCHIVE" -C "$OUT_DIR" Sigo.app
(cd "$OUT_DIR" && shasum -a 256 "$(basename "$UPDATE_ARCHIVE")" > "$(basename "$UPDATE_ARCHIVE").sha256")

# 9. Optional DMG installer for manual downloads (signed, notarized, stapled when SIGNED=true).
if [[ "$CREATE_DMG" == "true" ]]; then
  DMG_PATH="$OUT_DIR/Sigo-$VERSION-macos-aarch64.dmg"
  DMG_STAGE="$WORK_DIR/dmg-stage"
  mkdir -p "$DMG_STAGE"
  ditto "$APP_BUNDLE" "$DMG_STAGE/Sigo.app"
  ln -s /Applications "$DMG_STAGE/Applications"
  hdiutil create -volname "Sigo" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_PATH" >/dev/null
  if [[ "$SIGNED" == "true" ]]; then
    sign_item "$DMG_PATH"
    xcrun notarytool submit "$DMG_PATH" \
      --key "$NOTARY_API_KEY_FILE" \
      --key-id "$APPLE_API_KEY_ID" \
      --issuer "$APPLE_API_ISSUER" \
      --wait --output-format json > "$WORK_DIR/dmg-notarization.json"
    jq -e '.status == "Accepted"' "$WORK_DIR/dmg-notarization.json" >/dev/null
    xcrun stapler staple "$DMG_PATH"
    xcrun stapler validate "$DMG_PATH"
  fi
fi

# 10. Final verification pass via verify-nsh-bundle.sh.
SIGO_DESKTOP_SIGNED="$SIGNED" bash "$SCRIPT_DIR/verify-nsh-bundle.sh" \
  --app "$APP_BUNDLE" \
  --archive "$UPDATE_ARCHIVE" \
  --mode "$MODE" \
  --expected-version "$VERSION"

echo "Packaged Apple Silicon NSH Desktop app ($MODE, signed=$SIGNED):"
echo "  App:     $APP_BUNDLE"
echo "  Archive: $UPDATE_ARCHIVE"
