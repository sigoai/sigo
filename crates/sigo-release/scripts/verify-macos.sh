#!/usr/bin/env bash
# Verifies a signed, notarized macOS Rust `sigo` executable (ADR-0062, ADR-0072).
set -euo pipefail

executable=${1:?Provide the path to the signed macOS sigo executable}
arch=${2:?Provide the macOS target architecture (arm64 or x64)}

case "$arch" in
  arm64) mach_arch=arm64 ;;
  x64) mach_arch=x86_64 ;;
  *)
    echo "Unsupported macOS architecture: $arch" >&2
    exit 1
    ;;
esac

test "$(uname -s)" = Darwin
test -f "$executable" && test -x "$executable"
test "$(lipo -archs "$executable")" = "$mach_arch"

# Enforce ADR-0072 startup linkage invariant.
linked_libs=$(otool -L "$executable")
if grep -qE 'Security\.framework|CoreFoundation\.framework' <<< "$linked_libs"; then
  echo "Executable must not link Security.framework or CoreFoundation.framework." >&2
  printf '%s\n' "$linked_libs" >&2
  exit 1
fi

developer_id='identifier "sh.sigo.cli" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
codesign --verify --strict --verbose=2 -R="$developer_id" "$executable"
codesign --verify --strict --check-notarization --verbose=2 "$executable"
