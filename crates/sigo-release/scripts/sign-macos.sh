#!/usr/bin/env bash
# Signs and notarizes the stripped Rust `sigo` executable on macOS with Developer ID + Hardened
# Runtime (ADR-0062, ADR-0072). Used only by the isolated `.github/workflows/rust-release-archive.yml`
# workflow; does not alter existing TypeScript/Desktop release scripts.
set +x
set -euo pipefail

executable=${1:?Provide the path to the Rust sigo executable to sign in place}
arch=${2:?Provide the macOS target architecture (arm64 or x64)}

case "$(uname -m):$arch" in
  arm64:arm64) mach_arch=arm64 ;;
  x86_64:x64) mach_arch=x86_64 ;;
  *)
    echo "Sign the macOS Rust executable on its native architecture (got $(uname -m) for $arch)." >&2
    exit 1
    ;;
esac

test "$(uname -s)" = Darwin
test -f "$executable" && test -x "$executable"
test "$(lipo -archs "$executable")" = "$mach_arch"

# Enforce ADR-0072 startup linkage invariant before signing.
linked_libs=$(otool -L "$executable")
if grep -qE 'Security\.framework|CoreFoundation\.framework' <<< "$linked_libs"; then
  echo "Refusing to sign: executable links Security.framework or CoreFoundation.framework." >&2
  printf '%s\n' "$linked_libs" >&2
  exit 1
fi

: "${CSC_LINK:?Missing base64 Developer ID Application certificate}"
: "${CSC_KEY_PASSWORD:?Missing Developer ID Application certificate password}"
: "${APPLE_API_KEY_BASE64:?Missing App Store Connect API private key}"
: "${APPLE_API_KEY_ID:?Missing App Store Connect API key ID}"
: "${APPLE_API_ISSUER:?Missing App Store Connect API issuer ID}"
export -n CSC_LINK CSC_KEY_PASSWORD APPLE_API_KEY_BASE64 APPLE_API_KEY_ID APPLE_API_ISSUER

umask 077
root=$(mktemp -d "${TMPDIR:-/tmp}/sigo-rust-signing.XXXXXX")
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

# Pure Rust executable needs Hardened Runtime without JIT entitlements.
codesign --force --sign "$identity" --keychain "$keychain" --timestamp \
  --options runtime --identifier sh.sigo.cli "$executable"
chmod 0755 "$executable"

# Submit inside a temporary ZIP; Apple serves the notarization ticket by Mach-O CDHash.
ditto -c -k --norsrc "$executable" "$root/sigo.zip"
if ! xcrun notarytool submit "$root/sigo.zip" --key "$api_key" --key-id "$APPLE_API_KEY_ID" \
  --issuer "$APPLE_API_ISSUER" --wait --output-format json > "$root/notarization.json" 2>/dev/null; then
  echo "The macOS Rust CLI notarization submission failed." >&2
  jq -r '.id // empty | select(test("^[0-9a-fA-F-]{36}$"))' "$root/notarization.json" >&2 || true
  exit 1
fi
jq -e '.status == "Accepted"' "$root/notarization.json" >/dev/null

developer_id='identifier "sh.sigo.cli" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
codesign --verify --strict --verbose=2 -R="$developer_id" "$executable"
codesign --verify --strict --check-notarization --verbose=2 "$executable"
codesign --display --verbose=2 "$executable"
