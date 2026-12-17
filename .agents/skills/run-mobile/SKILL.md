---
name: run-mobile
description: Open the Sigo native app from the requested checkout on an iOS simulator, Android emulator, or physical device for manual testing. Use when the user asks to run, open, reload, or leave the app running for them to try.
---

# Run Mobile

Leave Sigo in the foreground on the selected target with Metro serving the requested checkout. The signed-in view, sign-in screen, or service selection screen is a valid handoff for a launch request. If the user wants to try a signed-in or terminal flow against a specific service, make that service reachable and report any sign-in step they need to complete. Use [verify-mobile](../verify-mobile/SKILL.md) for automated checks and [ship-mobile](../ship-mobile/SKILL.md) for distribution.

## Safety checks before launching

- Run from the requested checkout, including uncommitted changes. If dependencies are missing, run `pnpm install --frozen-lockfile` from the repository root first.
- Device preflight and ownership: follow [docs/agents/acceptance.md#code--device-ownership](../../../docs/agents/acceptance.md#code--device-ownership) for per-device locks, `agent-device` claims, stale recovery, and raw `simctl`/`adb` fallback rules. `pnpm dev:mobile` acquires its own per-device lock and claim itself, so do not wrap it in a second acquire.
- Do not rely on default `agent-device` idle expiry. For simulator and Android targets, `pnpm dev:mobile` leaves its owning `agent-device` session open for manual handoff and prints the exact close command `pnpm exec agent-device close --session <session>`; report it and run it before `verify-mobile` or another agent takes the device. Never silently close another agent's session. Physical iPhones keep the `devicectl` path with a claim preflight and open no `agent-device` session.

## Launch via `pnpm dev:mobile`

Use the repository harness entrypoint rather than assembling `xcrun` / `pod` / `expo` commands by hand. `pnpm dev:mobile` acquires the shared device directory lock itself before touching the device and releases it on exit:

```sh
pnpm dev:mobile --physical --detach           # Connected physical iPhone or Android phone
pnpm dev:mobile --simulator --detach          # iOS simulator (prefers an already booted simulator)
pnpm dev:mobile --android --detach            # Android device or running emulator
pnpm dev:mobile --device <id> --detach        # Explicit UDID, CoreDevice ID, Android serial, or name
```

What `pnpm dev:mobile` handles automatically:

- **Default service**: reads `EXPO_PUBLIC_SIGO_SERVICE_ORIGIN` (`https://api.sigo.sh`) and `EXPO_PUBLIC_EAS_PROJECT_ID` from `apps/mobile/eas.json` unless overridden by `--service <origin>`, `--service none` (for self-hosted onboarding tests), or an explicit `EXPO_PUBLIC_SIGO_SERVICE_ORIGIN` environment variable. See [service selection](../../../docs/self-host.md#switching-services-on-the-sign-in-screen).
- **Toolchain & workspace builds**: resolves `DEVELOPER_DIR` from `/Applications/Xcode*.app` when `xcode-select` points at Command Line Tools, locates `adb`, and builds `@sigo/mobile` workspace dependencies via Turbo.
- **Native reuse vs. rebuild**: fingerprints `apps/mobile` dependencies, `app.json`, `Podfile`, and `apps/mobile/modules/`. Reuses a matching debug install when safe; otherwise runs `prepare-ghostty`, `pod install` (when `ios/Pods` exists), and `expo run:{ios,android} --no-bundler`. Pass `--rebuild` to force a fresh native install.
- **Metro & launch gating**: uses `--lan` for physical iPhones and `--localhost` for simulators/Android, clears Metro cache automatically when the service origin changes (or on `--clear`), waits for `/status` to report `packager-status:running`, and launches `sh.sigo.app` with the resolved `-RCT_jsLocation` on physical iPhone or through the claimed `agent-device` session (`open ... --relaunch` with Metro args and `--no-test-ime` on Android, after configuring `adb reverse` on Android).
- **Ownership & cleanup**: acquires the per-device lock and checks physical-iPhone claims, verifies existing `agent-device` session ownership metadata before reuse (never reuses or closes another owner's session), claims simulator/Android devices with app-less `agent-device open` before probe/build/install, launches in the same session with `--relaunch` and Metro args, closes only its own session and releases the lock on failure or SIGINT/SIGTERM. Session names use `sigo-dev-<checkoutHash8>-<ios|and>-<deviceHash6>` hashed from `realpath(repositoryRoot)` and target identity.

Notes for edge cases:

- To start an Android emulator before running `pnpm dev:mobile --android`, pick an AVD from `emulator -list-avds` and start `emulator -avd "$avd"` in a persistent session.
- For manual testing on an iOS simulator, open **Device Hub** on Xcode 27+ (**Xcode > Open Developer Tool > Device Hub**) or the Simulator app on earlier versions.
- If a simulator build prompts for an Apple development team, build explicitly with `xcodebuild -workspace apps/mobile/ios/Sigo.xcworkspace -scheme Sigo -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath apps/mobile/ios/build/run-mobile CODE_SIGNING_ALLOWED=NO` and install via `xcrun simctl install "$udid" ...`.

## Confirm the handoff

An install or Metro listener alone is an intermediate result. Before replying:

1. Check the Metro log reported by `pnpm dev:mobile` (e.g. `~/.sigo-dev/mobile/metro-<port>.log`) to confirm a JS bundle reached the device without fatal errors.
2. Verify Sigo is visible and healthy on screen (no RedBox or unexpected error state):
   - Physical iPhone: `xcrun devicectl device capture screenshot --device "$udid" --destination <scratch.png>` (with `DEVELOPER_DIR` when needed)
   - iOS Simulator: `xcrun simctl io "$udid" screenshot <scratch.png>`
   - Android: `adb -s "$serial" exec-out screencap -p > <scratch.png>`
3. For simulator and Android targets, `pnpm dev:mobile` releases its per-device lock after launch/handoff checks finish and leaves its owning `agent-device` session open so the app stays running; record and report the printed `pnpm exec agent-device close --session <session>` command. Leave Metro and the app running, and report the target device, checkout, Metro URL, active service origin, whether the native binary was reused or rebuilt, screen reached, and any required user action. Run the printed close command before handing off to `verify-mobile`; `verify-mobile` must never silently close another agent's session. Physical iPhone handoff uses `devicectl` and opens no `agent-device` session to close.
