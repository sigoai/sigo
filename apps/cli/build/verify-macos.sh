#!/usr/bin/env bash
set -euo pipefail

executable=${1:?Provide the path to the unpacked executable}
arch=${2:?Provide the expected macOS target architecture}
case "$arch" in
  arm64) mach_arch=arm64 ;;
  x64) mach_arch=x86_64 ;;
  *) echo "Unsupported macOS target architecture: $arch" >&2; exit 1 ;;
esac
test -x "$executable"
test "$(lipo -archs "$executable")" = "$mach_arch"

# spctl's execute assessment expects an application bundle. For a bare Mach-O,
# enforce the Developer ID requirement and query Apple's ticket for the code.
developer_id='identifier "sh.sigo.cli" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
codesign --verify --strict --verbose=2 -R="$developer_id" "$executable"
codesign --verify --strict --check-notarization --verbose=2 "$executable"
codesign --display --verbose=2 "$executable"
