#!/usr/bin/env bash
set -euo pipefail

dmg=${1:?Please provide a DMG path}
expected_arch=${2:-$(uname -m)}
developer_id="anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
hdiutil verify "$dmg"
if [[ "${SIGO_DESKTOP_SIGNED:-false}" == true ]]; then
  codesign --verify -R="$developer_id" "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=4 "$dmg"
fi
root=$(mktemp -d /tmp/sigo-dmg.XXXXXX)
mount="$root/mount"
mkdir "$mount"
attached=false
cleanup() {
  if [[ "$attached" == true ]]; then
    hdiutil detach "$mount" || return
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg"
attached=true
app="$root/Sigo.app"
ditto "$mount/Sigo.app" "$app"
hdiutil detach "$mount"
attached=false

lipo "$app/Contents/MacOS/Sigo" -verify_arch "$expected_arch"
# The terminal host was removed (ADR-0028), so the only allowed unpacked native module is the
# `@parcel/watcher` prebuilt binary for this architecture (electron-builder.yml asarUnpack).
case "$expected_arch" in
  arm64) node_arch=arm64 ;;
  x86_64) node_arch=x64 ;;
  *) echo "Unsupported architecture: $expected_arch" >&2; exit 1 ;;
esac
unpacked="$app/Contents/Resources/app.asar.unpacked"
if [[ -e "$unpacked" ]]; then
  watcher_dir="node_modules/@parcel/watcher-darwin-$node_arch"
  unexpected=$(cd "$unpacked" && find . -type f ! -path "./$watcher_dir/*")
  if [[ -n "$unexpected" ]]; then
    echo "DMG contains unexpected app.asar.unpacked files:" >&2
    echo "$unexpected" >&2
    exit 1
  fi
  watcher_binary="$unpacked/$watcher_dir/watcher.node"
  if [[ -e "$watcher_binary" ]]; then
    lipo "$watcher_binary" -verify_arch "$expected_arch"
  fi
fi
codesign --verify --deep --strict "$app"
if [[ "${SIGO_DESKTOP_SIGNED:-false}" == true ]]; then
  codesign --verify -R="$developer_id" "$app"
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=4 "$app"
fi

executable="$app/Contents/MacOS/Sigo"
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
