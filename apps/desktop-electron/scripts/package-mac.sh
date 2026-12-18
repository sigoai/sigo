#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

version=${1:?Please provide a version number, e.g. 0.1.0}
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ || "$version" == 0.0.0 ]]; then
  echo "Please provide a valid three-part version number, e.g. 0.1.0." >&2
  exit 1
fi

case "$(uname -m)" in
  arm64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *) echo "Current host architecture is not supported for macOS packaging." >&2; exit 1 ;;
esac

# Desktop packages the Web build output (including wasm libghostty-vt and the wgpu renderer) plus `@parcel/watcher` prebuilt N-API binaries (unpacked into app.asar.unpacked by electron-builder; no node-gyp rebuild needed).
if [[ ! -s ../web/dist/index.html ]]; then
  echo "Missing Web build output. Build desktop dependencies first (pnpm exec turbo run build --filter=@sigo/desktop-electron...)." >&2
  exit 1
fi

options=()
case "${SIGO_DESKTOP_SIGNED:-false}" in
  true)
    : "${CSC_LINK:?Missing Developer ID Application certificate}"
    : "${CSC_KEY_PASSWORD:?Missing certificate password}"
    : "${APPLE_API_KEY:?Missing App Store Connect API private key file path}"
    : "${APPLE_API_KEY_ID:?Missing App Store Connect Key ID}"
    : "${APPLE_API_ISSUER:?Missing App Store Connect Issuer ID}"
    runtime=dist/host-daemon-release/sigo
    if [[ ! -x "$runtime" ]]; then
      echo "Missing signed Host daemon runtime from the macOS CLI build." >&2
      exit 1
    fi
    bash ../../crates/sigo-release/scripts/verify-macos.sh "$runtime" "$arch"
    bash scripts/verify-runtime-version.sh "$runtime" "$version"
    options+=(-c.forceCodeSigning=true -c.dmg.sign=true)
    ;;
  false)
    export CSC_IDENTITY_AUTO_DISCOVERY=false
    unset CSC_LINK CSC_NAME CSC_KEY_PASSWORD
    options+=(-c.mac.identity=- -c.mac.notarize=false -c.mac.hardenedRuntime=false)
    ;;
  *) echo "SIGO_DESKTOP_SIGNED must be true or false." >&2; exit 1 ;;
esac

# electron-builder 26's pnpm collector misses transitive dependencies of repeated workspace links.
# Use the packager's filesystem traversal to collect the full production dependency tree from locked node_modules.
npm_config_user_agent=traversal ./node_modules/.bin/electron-builder --mac "--$arch" --publish never \
  "-c.extraMetadata.version=$version" "${options[@]}"

output_dir="../../.scratch/desktop-package"
dmg="$output_dir/Sigo-$version-mac-$arch.dmg"
zip="$output_dir/Sigo-$version-mac-$arch.zip"
blockmap="$zip.blockmap"
for artifact in "$dmg" "$zip" "$blockmap"; do
  if [[ ! -s "$artifact" ]]; then
    echo "Expected macOS packaging output is missing or empty: $artifact" >&2
    exit 1
  fi
done

if [[ "${SIGO_DESKTOP_SIGNED:-false}" == true ]]; then
  # electron-builder signs, notarizes, and staples Sigo.app before packing both .dmg and .zip;
  # submit and staple the outer .dmg container here as well.
  app_directory=mac
  if [[ "$arch" == arm64 ]]; then app_directory=mac-arm64; fi
  packaged_runtime="$output_dir/$app_directory/Sigo.app/Contents/Resources/host-daemon/sigo"
  cmp -s "$runtime" "$packaged_runtime"
  bash ../../crates/sigo-release/scripts/verify-macos.sh "$packaged_runtime" "$arch"
  xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY" \
    --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait
  xcrun stapler staple "$dmg"
fi
