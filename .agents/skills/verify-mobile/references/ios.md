# iOS Build & Device Notes

Invoked from [verify-mobile](../SKILL.md). Shared setup, account service, probe checks, and cleanup live in the main skill and [docs/agents/acceptance.md](../../../../docs/agents/acceptance.md).

## Ownership & Lock

Follow [docs/agents/acceptance.md#code--device-ownership](../../../../docs/agents/acceptance.md#code--device-ownership) for the per-device lock, `agent-device` claim, and cleanup rules before booting, installing, or driving this simulator.

## Prerequisites & Builds

Requires macOS, Xcode, CocoaPods, and an installed iOS simulator runtime (`xcodebuild -version`, `xcrun simctl list runtimes`, `pod --version`). If `xcode-select -p` points to `CommandLineTools` while Xcode is installed under `/Applications/Xcode*.app`, export `DEVELOPER_DIR=/Applications/<Xcode>.app/Contents/Developer` (or run `sudo xcode-select -s ...`). Physical iPhones additionally require Apple signing, device trust, and Developer Mode.

Boot and build for a simulator (prefer UDID when multiple simulators exist):

```sh
xcrun simctl list devices available
xcrun simctl boot <UDID>
open -a Simulator
pnpm --filter @sigo/mobile ios --device <UDID> --port <metro-port>
```

Physical device:

```sh
xcrun devicectl list devices
pnpm --filter @sigo/mobile ios --device "<device-name-or-UDID>"
```

On first physical-device install, trust the developer certificate under `Settings → General → VPN & Device Management`. Always build from the checkout under test (the package script downloads and verifies Ghostty xcframework, checks Pods/bundle ID, and runs Expo). Rebuild natively after native/dependency/entitlement changes; reuse the build and Metro reload for JS-only edits.

## Metro, Launch & Deep Links

Keep the build's service origin and Metro port aligned with your verification session. Reload JS via `pnpm exec agent-device metro reload --session "$DEVICE_SESSION"` (or press `r` in Metro). If the app falls back to port 8081, pass the explicit launch argument:

```sh
xcrun simctl launch <UDID> sh.sigo.app -RCT_jsLocation localhost:<metro-port>
```

Open deep links on a simulator with:

```sh
xcrun simctl openurl <UDID> "<sigo-url>"
```

## Rotation, Screenshots & Cleanup

Rotate simulators via `Device → Rotate Left/Right` (`⌘←` / `⌘→`) or rotate physical hardware; wait for layout and the 150ms resize debounce before reading `$ROOT/probe.sock`.

Capture screenshots with `agent-device screenshot` or `xcrun simctl io <UDID> screenshot <abs-path>`.

On cleanup, close only your own `agent-device` session first, then terminate `sh.sigo.app` only if launched by this run, run `xcrun simctl shutdown <UDID>` only if this run booted the simulator, and release your per-device lock token per [docs/agents/acceptance.md#code--device-ownership](../../../../docs/agents/acceptance.md#code--device-ownership). Preserve existing device data.

## Common Failures

- `prepare-ghostty` download failure: check network and retry via the package script (do not skip checksum verification).
- Metro cannot resolve workspace packages: run `pnpm build` at the repository root and reload Metro.
- Pods or signing error: inspect the full log to distinguish missing Apple team/signing credentials from code defects.
- Missing OS CJK IME: verify UTF-8 transport via paste/fill and explicitly mark real IME candidate composition `Unverified`.
