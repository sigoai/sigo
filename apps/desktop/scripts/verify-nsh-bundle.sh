#!/usr/bin/env bash
# Verifies a packaged Apple Silicon macOS NSH Sigo.app bundle and its post-staple complete-app
# update archive (ADR-0087 sections 1 & 7).
set -euo pipefail

APP_BUNDLE=""
ARCHIVE_PATH=""
MODE="release"
EXPECTED_VERSION=""
SIGNED="${SIGO_DESKTOP_SIGNED:-false}"
NOTARIZED="true"

usage() {
  cat >&2 <<'EOF'
Usage: bash apps/desktop/scripts/verify-nsh-bundle.sh \
  --app <path/to/Sigo.app> \
  [--archive <path/to/Sigo-X.Y.Z-macos-aarch64.tar.gz>] \
  [--mode release|automation] \
  [--expected-version <X.Y.Z>] \
  [--notarized true|false]
EOF
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app) APP_BUNDLE=${2:-}; shift 2 ;;
    --archive) ARCHIVE_PATH=${2:-}; shift 2 ;;
    --mode) MODE=${2:-}; shift 2 ;;
    --expected-version) EXPECTED_VERSION=${2:-}; shift 2 ;;
    --notarized) NOTARIZED=${2:-}; shift 2 ;;
    -h|--help) usage ;;
    *) echo "Unknown argument: $1" >&2; usage ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "verify-nsh-bundle.sh must run on macOS." >&2
  exit 1
fi

# Only the exact word skips the ticket check, and never for an archive that could be published.
if [[ "$NOTARIZED" != "true" && "$NOTARIZED" != "false" ]] ||
  [[ "$NOTARIZED" == "false" && -n "$ARCHIVE_PATH" ]]; then
  echo "--notarized must be true or false, and an --archive must be notarized." >&2
  exit 1
fi

if [[ -z "$APP_BUNDLE" || ! -d "$APP_BUNDLE" ]]; then
  echo "Missing Sigo.app bundle: $APP_BUNDLE" >&2
  exit 1
fi

verify_bundle_dir() {
  local bundle=$1
  local label=$2
  local main_bin="$bundle/Contents/MacOS/Sigo"
  local daemon_bin="$bundle/Contents/Resources/host-daemon/sigo"
  local web_dist_dir="$bundle/Contents/Resources/web-dist"
  local plist="$bundle/Contents/Info.plist"
  local icon_file

  node "$(dirname "${BASH_SOURCE[0]}")/check-no-web-workbench.mjs" "$bundle"

  # NSH writes AppIcon.icns and registers it for Finder and the Dock.
  icon_file=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIconFile" "$plist" 2>/dev/null || true)
  if [[ "${icon_file%.icns}" != "AppIcon" ]]; then
    echo "$label must declare AppIcon in CFBundleIconFile." >&2
    exit 1
  fi
  if [[ ! -s "$bundle/Contents/Resources/AppIcon.icns" ]]; then
    echo "$label missing bundled app icon: Contents/Resources/AppIcon.icns" >&2
    exit 1
  fi

  if [[ ! -x "$main_bin" ]]; then
    echo "$label missing executable: $main_bin" >&2
    exit 1
  fi
  if [[ ! -x "$daemon_bin" ]]; then
    echo "$label missing bundled Host daemon executable: $daemon_bin" >&2
    exit 1
  fi
  if [[ ! -s "$web_dist_dir/index.html" ]]; then
    echo "$label missing bundled Web entrypoint: $web_dist_dir/index.html" >&2
    exit 1
  fi
  if [[ ! -d "$web_dist_dir/assets" ]]; then
    echo "$label missing bundled Web assets directory: $web_dist_dir/assets" >&2
    exit 1
  fi
  # Read all of find's output: `grep -q` exits early, and under pipefail the SIGPIPE looks like no match.
  if ! find "$web_dist_dir/assets" -maxdepth 1 -type f -name "*.js" | grep . >/dev/null; then
    echo "$label missing bundled Web JS assets under: $web_dist_dir/assets" >&2
    exit 1
  fi
  if ! find "$web_dist_dir/assets" -maxdepth 1 -type f -name "*.css" | grep . >/dev/null; then
    echo "$label missing bundled Web CSS assets under: $web_dist_dir/assets" >&2
    exit 1
  fi

  # Apple Silicon arm64 ONLY (no x86_64, no universal).
  local main_archs daemon_archs
  main_archs=$(lipo -archs "$main_bin")
  daemon_archs=$(lipo -archs "$daemon_bin")
  if [[ "$main_archs" != "arm64" ]]; then
    echo "$label main binary must be arm64 only, got: $main_archs" >&2
    exit 1
  fi
  if [[ "$daemon_archs" != "arm64" ]]; then
    echo "$label Host daemon must be arm64 only, got: $daemon_archs" >&2
    exit 1
  fi

  # ADR-0072: Host daemon must not link Security.framework or CoreFoundation.framework.
  local daemon_libs
  daemon_libs=$(otool -L "$daemon_bin")
  if grep -qE 'Security\.framework|CoreFoundation\.framework' <<< "$daemon_libs"; then
    echo "$label Host daemon links forbidden macOS framework." >&2
    exit 1
  fi

  # ADR-0087 section 7: zero `.nshpkg` OTA packages anywhere inside the bundle.
  local ota_files
  ota_files=$(find "$bundle" -name "*.nshpkg")
  if [[ -n "$ota_files" ]]; then
    echo "$label contains forbidden .nshpkg OTA files: $ota_files" >&2
    exit 1
  fi

  # Bundle version check.
  if [[ -n "$EXPECTED_VERSION" ]]; then
    local plist_version
    plist_version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$plist")
    if [[ "$plist_version" != "$EXPECTED_VERSION" ]]; then
      echo "$label CFBundleShortVersionString mismatch: expected $EXPECTED_VERSION, got $plist_version" >&2
      exit 1
    fi
  fi

  # Hardened Runtime + deep strict signature verification on both outer app and bundled daemon.
  codesign --verify --deep --strict --verbose=2 "$bundle"
  codesign --verify --strict --verbose=2 "$daemon_bin"

  local app_cs_info daemon_cs_info
  app_cs_info=$(codesign -dvvv "$bundle" 2>&1)
  daemon_cs_info=$(codesign -dvvv "$daemon_bin" 2>&1)
  if ! grep -q "flags=.*runtime" <<< "$app_cs_info"; then
    echo "$label is missing Hardened Runtime flag." >&2
    printf '%s\n' "$app_cs_info" >&2
    exit 1
  fi
  if ! grep -q "flags=.*runtime" <<< "$daemon_cs_info"; then
    echo "$label Host daemon is missing Hardened Runtime flag." >&2
    printf '%s\n' "$daemon_cs_info" >&2
    exit 1
  fi

  if [[ "$SIGNED" == "true" ]]; then
    local developer_id='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
    codesign --verify -R="$developer_id" "$bundle"
    codesign --verify --strict --verbose=2 -R="identifier \"sh.sigo.cli\" and $developer_id" "$daemon_bin"
    if [[ "$NOTARIZED" == "true" ]]; then
      xcrun stapler validate "$bundle"
      spctl --assess --type execute --verbose=4 "$bundle"
    fi
  fi

  # Release builds must strip all automation seam and dev/test-only override markers.
  if [[ "$MODE" == "release" ]]; then
    for forbidden in \
      "sigo.automation.v1" \
      "window.screenshot" \
      "window.setSize" \
      "SIGO_AUTOMATION_SOCKET" \
      "SIGO_TEST_UPDATE_FEED_URL" \
      "SIGO_TEST_UPDATE_PUBLIC_KEY" \
      "SIGO_TEST_IDLE_SECONDS_FILE" \
      "SIGO_DEV_LAUNCH" \
      "SIGO_HOST_DAEMON_BIN" \
      "SIGO_MANAGE_HOST_DAEMON" \
      "SIGO_DESKTOP_DAEMON_MODE" \
      "SIGO_WEB_INSPECTABLE"; do
      if LC_ALL=C grep -qF "$forbidden" "$main_bin"; then
        echo "$label release binary must not contain dev/test-only marker: $forbidden" >&2
        exit 1
      fi
    done
    # A signed release must verify its bundled runtime before running it. The build decides that, and
    # only such a build links the Team ID requirement from crates/sigo-os-service/src/service.rs.
    if [[ "$SIGNED" == "true" ]] &&
      ! LC_ALL=C grep -qF 'certificate leaf[subject.OU]' "$main_bin"; then
      echo "$label signed release does not verify its bundled Host daemon; build it with SIGO_DESKTOP_SIGNED=true." >&2
      exit 1
    fi
  fi
}

verify_bundle_dir "$APP_BUNDLE" "Sigo.app"

if [[ -n "$ARCHIVE_PATH" ]]; then
  if [[ ! -s "$ARCHIVE_PATH" ]]; then
    echo "Missing or empty update archive: $ARCHIVE_PATH" >&2
    exit 1
  fi
  if [[ "$ARCHIVE_PATH" == *.nshpkg ]]; then
    echo "Update archive must be a complete-app .tar.gz, never .nshpkg: $ARCHIVE_PATH" >&2
    exit 1
  fi
  if [[ -f "${ARCHIVE_PATH}.sha256" ]]; then
    (cd "$(dirname "$ARCHIVE_PATH")" && shasum -a 256 -c "$(basename "${ARCHIVE_PATH}.sha256")" >/dev/null)
  fi

  extract_root=$(mktemp -d "${TMPDIR:-/tmp}/sigo-nsh-verify.XXXXXX")
  trap 'rm -rf -- "$extract_root"' EXIT
  tar -xzf "$ARCHIVE_PATH" -C "$extract_root"
  verify_bundle_dir "$extract_root/Sigo.app" "Update archive Sigo.app"
fi

echo "Verified NSH arm64 bundle ($MODE, signed=$SIGNED): $APP_BUNDLE"
