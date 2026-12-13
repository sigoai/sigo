#!/bin/bash
set -euo pipefail

mode=${1:-validate}
case "$mode" in
    validate|register) ;;
    *) echo "Usage: bash $0 [validate|register]" >&2; exit 2 ;;
esac

source_dir=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d /tmp/sigo-registration.XXXXXX)
bundle="$root/Sigo Platform Spike.app"
contents="$bundle/Contents"
agent="$contents/Library/LaunchAgents/agent.plist"
executable="$contents/MacOS/registration"
identifier="org.sigo.platform-spike.$(/usr/bin/uuidgen | tr '[:upper:]' '[:lower:]')"
legacy_label="$identifier.legacy"
legacy_path="$HOME/Library/LaunchAgents/$legacy_label.plist"
domain="gui/$(id -u)"
legacy_attempted=0
service_attempted=0

cleanup() {
    if (( service_attempted )); then
        "$executable" unregister || true
    fi
    if (( legacy_attempted )); then
        launchctl bootout "$domain/$legacy_label" || true
        rm -f "$legacy_path"
    fi
    rm -rf "$root"
}
trap cleanup EXIT

mkdir -p "$contents/MacOS" "$(dirname "$agent")"
swiftc "$source_dir/registration.swift" -o "$executable"
cp "$executable" "$root/legacy"

plist() {
    /usr/libexec/PlistBuddy "$@"
}

plist -c "Add :CFBundleIdentifier string $identifier" \
    -c "Add :CFBundleName string Sigo Platform Spike" \
    -c "Add :CFBundleExecutable string registration" \
    -c "Add :CFBundlePackageType string APPL" "$contents/Info.plist"
plist -c "Add :Label string $identifier.sm" \
    -c "Add :BundleProgram string Contents/MacOS/registration" \
    -c "Add :ProgramArguments array" \
    -c "Add :ProgramArguments:0 string registration" \
    -c "Add :ProgramArguments:1 string mark" \
    -c "Add :ProgramArguments:2 string $root/sm-started" \
    -c "Add :RunAtLoad bool true" "$agent"
plist -c "Add :Label string $legacy_label" \
    -c "Add :ProgramArguments array" \
    -c "Add :ProgramArguments:0 string $root/legacy" \
    -c "Add :ProgramArguments:1 string mark" \
    -c "Add :ProgramArguments:2 string $root/legacy-started" \
    -c "Add :RunAtLoad bool true" "$root/legacy.plist"

codesign --force --sign "${SIGO_SPIKE_SIGN_IDENTITY:--}" "$root/legacy"
codesign --force --sign "${SIGO_SPIKE_SIGN_IDENTITY:--}" "$bundle"
codesign --verify --strict "$root/legacy"
codesign --verify --strict "$bundle"
codesign -dv "$root/legacy" "$bundle"
plutil -lint "$contents/Info.plist" "$agent" "$root/legacy.plist"
echo "Standalone executable:"
"$root/legacy" status
echo "Bundled executable:"
"$executable" status

if [[ "$mode" == register ]]; then
    # Use register only in a disposable macOS login. It adds background item records.
    mkdir -p "$(dirname "$legacy_path")"
    legacy_attempted=1
    cp -n "$root/legacy.plist" "$legacy_path"
    launchctl bootstrap "$domain" "$legacy_path"
    service_attempted=1
    "$executable" register
    echo "Observe notifications and System Settings > General > Login Items & Extensions."
    echo "Look for $identifier, the standalone legacy executable, and Sigo Platform Spike."
    echo "Press Return after recording the display names and approval status."
    read -r
    "$executable" status
    for marker in "$root/legacy-started" "$root/sm-started"; do
        if [[ -f "$marker" ]]; then
            echo "${marker##*/}: started"
        else
            echo "${marker##*/}: missing"
        fi
    done
fi
