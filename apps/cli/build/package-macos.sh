#!/usr/bin/env bash
set +x
set -euo pipefail

arch=${1:?Provide the macOS target architecture}
archive=${2:?Provide an absolute path for the output ZIP}
case "$(uname -m):$arch" in
  arm64:arm64|x86_64:x64) ;;
  *) echo "Build the macOS CLI on its native architecture." >&2; exit 1 ;;
esac
test "$(uname -s)" = Darwin
[[ "$archive" == /*.zip && ! -e "$archive" ]]

: "${CSC_LINK:?Missing base64 Developer ID Application certificate}"
: "${CSC_KEY_PASSWORD:?Missing Developer ID Application certificate password}"
: "${APPLE_API_KEY_BASE64:?Missing App Store Connect API private key}"
: "${APPLE_API_KEY_ID:?Missing App Store Connect API key ID}"
: "${APPLE_API_ISSUER:?Missing App Store Connect API issuer ID}"
# Keep the CI secrets out of child process environments, including the compiler.
export -n CSC_LINK CSC_KEY_PASSWORD APPLE_API_KEY_BASE64 APPLE_API_KEY_ID APPLE_API_ISSUER

umask 077
root=$(mktemp -d "${TMPDIR:-/tmp}/sigo-cli-signing.XXXXXX")
keychain="$root/signing.keychain-db"
previous_keychains=()
search_list_changed=false
cleanup() {
  if [[ "$search_list_changed" == true ]]; then
    security list-keychains -d user -s ${previous_keychains[@]+"${previous_keychains[@]}"} || true
  fi
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf -- "$root"
}
trap cleanup EXIT

keychains=$(security list-keychains -d user)
while IFS= read -r path; do
  [[ -z "$path" ]] || previous_keychains+=("$path")
done < <(printf '%s\n' "$keychains" | sed -E 's/^[[:space:]]*"//; s/"$//')

quiet() {
  local description=$1
  shift
  if ! "$@" >/dev/null 2>&1; then
    echo "$description failed." >&2
    exit 1
  fi
}

certificate="$root/developer-id.p12"
api_key="$root/notary-api.p8"
printf '%s' "$CSC_LINK" | quiet "Decoding the Developer ID certificate" base64 -D -o "$certificate"
printf '%s' "$APPLE_API_KEY_BASE64" | quiet "Decoding the App Store Connect key" base64 -D -o "$api_key"
unset CSC_LINK APPLE_API_KEY_BASE64
password=$(openssl rand -hex 24)
quiet "Creating the signing keychain" security create-keychain -p "$password" "$keychain"
quiet "Unlocking the signing keychain" security unlock-keychain -p "$password" "$keychain"
# The array can be empty on a fresh macOS Bash 3.2 runner.
search_list_changed=true
security list-keychains -d user -s "$keychain" ${previous_keychains[@]+"${previous_keychains[@]}"}
quiet "Importing the Developer ID identity" security import "$certificate" -k "$keychain" \
  -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign
quiet "Authorizing codesign" security set-key-partition-list -S apple-tool:,apple: \
  -s -k "$password" "$keychain"
unset CSC_KEY_PASSWORD password
rm -f -- "$certificate"

identity=$(security find-identity -v -p codesigning "$keychain" |
  awk '/"Developer ID Application:/ { print $2; count++ } END { if (count != 1) exit 1 }') || {
  echo "Expected one valid Developer ID Application identity in the signing keychain." >&2
  exit 1
}
sign() {
  codesign --force --sign "$identity" --keychain "$keychain" --timestamp --options runtime "$@"
}

# The compiled CLI loads this embedded addon at runtime. Sign a copy with the same
# team as the executable so Hardened Runtime library validation stays enabled.
watcher=$(pnpm --filter @sigo/cli exec node -p \
  'require("node:module").createRequire(require.resolve("@parcel/watcher")).resolve("@parcel/watcher-darwin-" + process.arch)')
cp "$watcher" "$root/watcher.node"
chmod u+w "$root/watcher.node"
sign "$root/watcher.node"
pnpm --filter @sigo/cli build:binary "$root/sigo" "bun-darwin-$arch" "$root/watcher.node"
entitlements="$(dirname "$0")/macos-entitlements.plist"
sign --identifier sh.sigo.cli --entitlements "$entitlements" "$root/sigo"
codesign --verify --strict "$root/sigo"
chmod 0755 "$root/sigo"

# A standalone executable cannot carry a stapled ticket. Apple serves the ticket
# for the signed executable submitted inside this ZIP.
ditto -c -k --norsrc "$root/sigo" "$root/sigo.zip"
if ! xcrun notarytool submit "$root/sigo.zip" --key "$api_key" --key-id "$APPLE_API_KEY_ID" \
  --issuer "$APPLE_API_ISSUER" --wait --output-format json > "$root/notarization.json" 2>/dev/null; then
  echo "The macOS CLI notarization submission failed." >&2
  jq -r '.id // empty | select(test("^[0-9a-fA-F-]{36}$"))' "$root/notarization.json" >&2 || true
  exit 1
fi
jq -e '.status == "Accepted"' "$root/notarization.json" >/dev/null
mv "$root/sigo.zip" "$archive"
