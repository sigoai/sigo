#!/usr/bin/env bash
set -euo pipefail

dmg=${1:?Please provide a DMG path}
hdiutil verify "$dmg"
if [[ "${SIGO_DESKTOP_SIGNED:-false}" == true ]]; then
  codesign --verify "$dmg"
  xcrun stapler validate "$dmg"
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

lipo "$app/Contents/MacOS/Sigo" -verify_arch "$(uname -m)"
# The terminal host was removed (ADR-0028), so the only allowed unpacked native module is the
# `@parcel/watcher` prebuilt binary for this architecture (electron-builder.yml asarUnpack).
case "$(uname -m)" in
  arm64) node_arch=arm64 ;;
  x86_64) node_arch=x64 ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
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
    lipo "$watcher_binary" -verify_arch "$(uname -m)"
  fi
fi
codesign --verify --deep --strict "$app"
if [[ "${SIGO_DESKTOP_SIGNED:-false}" == true ]]; then
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=4 "$app"
fi

SIGO_TEST_DESKTOP=1 SIGO_TEST_DESKTOP_EXECUTABLE="$app/Contents/MacOS/Sigo" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts --project=desktop \
  tooling/tests/desktop-hosting.spec.ts -g 'desktop protocol serves built web assets directly'
