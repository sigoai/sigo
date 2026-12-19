#!/usr/bin/env bash
set -euo pipefail

dmg=${1:?Please provide a DMG path}
expected_arch=${2:-$(uname -m)}
zip=${3:-}
if [[ -z "$zip" ]]; then
  if [[ "$dmg" != *.dmg ]]; then
    echo "Expected DMG path ending in .dmg (or pass an explicit ZIP path as the third argument): $dmg" >&2
    exit 1
  fi
  zip="${dmg%.dmg}.zip"
fi
blockmap="${zip}.blockmap"

case "$expected_arch" in
  arm64) node_arch=arm64 ;;
  x86_64) node_arch=x64 ;;
  *) echo "Unsupported architecture: $expected_arch" >&2; exit 1 ;;
esac

if [[ ! -s "$zip" ]]; then
  echo "Missing or empty macOS update archive: $zip" >&2
  exit 1
fi
if [[ ! -s "$blockmap" ]]; then
  echo "Missing or empty macOS update blockmap: $blockmap" >&2
  exit 1
fi

node --input-type=module - "$zip" "$blockmap" <<'JS'
import { readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const [zipPath, blockmapPath] = process.argv.slice(2);
const zipSize = statSync(zipPath).size;
const blockmap = JSON.parse(gunzipSync(readFileSync(blockmapPath)).toString("utf8"));
if (blockmap?.version !== "2" || !Array.isArray(blockmap.files) || blockmap.files.length === 0) {
  throw new Error(`Invalid blockmap v2 structure in ${blockmapPath}`);
}
const primary = blockmap.files[0];
if (
  !Array.isArray(primary?.sizes) ||
  !Array.isArray(primary?.checksums) ||
  primary.sizes.length === 0 ||
  primary.sizes.length !== primary.checksums.length
) {
  throw new Error(`Invalid blockmap file entries in ${blockmapPath}`);
}
const total = primary.sizes.reduce((sum, value) => sum + value, 0);
if (total !== zipSize) {
  throw new Error(
    `Blockmap size mismatch for ${blockmapPath}: expected ${zipSize} bytes, got ${total} bytes`,
  );
}
JS

developer_id="anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
hdiutil verify "$dmg"
if [[ "${SIGO_DESKTOP_SIGNED:-false}" == true ]]; then
  codesign --verify -R="$developer_id" "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=4 "$dmg"
fi

root=$(mktemp -d /tmp/sigo-dmg.XXXXXX)
mount="$root/mount"
dmg_dir="$root/dmg"
zip_dir="$root/zip"
mkdir "$mount" "$dmg_dir" "$zip_dir"
attached=false
cleanup() {
  if [[ "$attached" == true ]]; then
    hdiutil detach "$mount" || return
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT

verify_app_bundle() {
  local bundle=$1
  local label=$2
  if [[ ! -d "$bundle" ]]; then
    echo "$label does not contain Sigo.app: $bundle" >&2
    exit 1
  fi
  lipo "$bundle/Contents/MacOS/Sigo" -verify_arch "$expected_arch"
  # The terminal host was removed (ADR-0028), so the only allowed unpacked native module is the
  # `@parcel/watcher` prebuilt binary for this architecture (electron-builder.yml asarUnpack).
  local unpacked="$bundle/Contents/Resources/app.asar.unpacked"
  if [[ -e "$unpacked" ]]; then
    local watcher_dir="node_modules/@parcel/watcher-darwin-$node_arch"
    local unexpected
    unexpected=$(cd "$unpacked" && find . -type f ! -path "./$watcher_dir/*")
    if [[ -n "$unexpected" ]]; then
      echo "$label contains unexpected app.asar.unpacked files:" >&2
      echo "$unexpected" >&2
      exit 1
    fi
    local watcher_binary="$unpacked/$watcher_dir/watcher.node"
    if [[ -e "$watcher_binary" ]]; then
      lipo "$watcher_binary" -verify_arch "$expected_arch"
    fi
  fi
  codesign --verify --deep --strict "$bundle"
  if [[ "${SIGO_DESKTOP_SIGNED:-false}" == true ]]; then
    codesign --verify -R="$developer_id" "$bundle"
    xcrun stapler validate "$bundle"
    spctl --assess --type execute --verbose=4 "$bundle"
  fi
}

hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg"
attached=true
app="$dmg_dir/Sigo.app"
ditto "$mount/Sigo.app" "$app"
hdiutil detach "$mount"
attached=false

verify_app_bundle "$app" "DMG"

ditto -x -k "$zip" "$zip_dir"
zip_app="$zip_dir/Sigo.app"
verify_app_bundle "$zip_app" "ZIP"

dmg_version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")
zip_version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$zip_app/Contents/Info.plist")
if [[ "$dmg_version" != "$zip_version" ]]; then
  echo "DMG and ZIP bundle versions differ: dmg=$dmg_version zip=$zip_version" >&2
  exit 1
fi

executable="$app/Contents/MacOS/Sigo"
# Signed and unsigned bundles both ship the Host daemon. Start it outside Electron in every run,
# otherwise unsigned previews launch with no local Environment and fall back to the account service.
export SIGO_TEST_DESKTOP_RUNTIME="$app/Contents/Resources/host-daemon/sigo"
test -x "$SIGO_TEST_DESKTOP_RUNTIME"
if [[ "${SIGO_TEST_MAC_INTEL_ROSETTA:-0}" == 1 ]]; then
  : "${SIGO_TEST_HC:?The Rosetta terminal check requires an isolated Core}"
  executable="$root/launch-intel"
  printf '#!/bin/bash\nexec /usr/bin/arch -x86_64 %q "$@"\n' "$app/Contents/MacOS/Sigo" > "$executable"
  chmod +x "$executable"
  # Populate Rosetta's translation cache before starting Playwright's launch timer.
  node --input-type=module - "$executable" <<'JS'
import { spawnSync } from "node:child_process";
const result = spawnSync(process.argv[2], ["-p", "process.arch"], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  encoding: "utf8",
  timeout: 180_000,
});
if (result.error) throw result.error;
if (result.status !== 0 || result.stdout.trim() !== "x64") {
  throw new Error(`Could not warm the x64 Electron runtime (${result.status}): ${result.stderr}`);
}
JS
else
  SIGO_TEST_DESKTOP=1 SIGO_TEST_DESKTOP_EXECUTABLE="$executable" \
    pnpm exec playwright test --config tooling/tests/playwright.config.ts --project=desktop \
    tooling/tests/desktop-hosting.spec.ts -g 'desktop protocol serves built web assets directly'
fi

if [[ -n "${SIGO_TEST_HC:-}" ]]; then
  SIGO_TEST_DESKTOP=1 SIGO_TEST_DESKTOP_EXECUTABLE="$executable" \
    pnpm exec playwright test --config tooling/tests/playwright.config.ts --project=desktop \
    tooling/tests/desktop-package.spec.ts
fi
