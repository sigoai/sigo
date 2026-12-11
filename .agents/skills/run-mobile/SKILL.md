---
name: run-mobile
description: Open the Sigo native app from the requested checkout on an iOS simulator, Android emulator, or physical device for manual testing. Use when the user asks to run, open, reload, or leave the app running for them to try.
---

# Run Mobile

Leave Sigo in the foreground on the selected target with Metro serving the requested checkout. The sign-in or service selection screen is a valid handoff for a launch request. If the user wants to try a signed-in or terminal flow, make the requested service reachable and report any sign-in step they need to complete. Use [verify-mobile](../verify-mobile/SKILL.md) for automated checks and [ship-mobile](../ship-mobile/SKILL.md) for distribution.

## Select the target and Metro

- Run from the requested checkout, including its uncommitted changes. Use the requested device. Otherwise prefer an available, idle simulator or emulator for the requested platform. If the platform is unspecified, favor the host's usable local virtual device (iOS on macOS with Xcode, Android where an emulator is available). When several devices are plausible, prefer an idle booted device with a known compatible Sigo debug build. Ask only when the remaining choice matters.
- Identify the simulator by UDID with `xcrun simctl list devices available`, or the Android target by serial with `adb devices -l`. To start an Android emulator, choose an AVD from `emulator -list-avds` and run `emulator -avd "$avd"` in a persistent session. Get a running emulator's AVD name with `adb -s "$serial" emu avd name` for Expo's `--device` argument. Boot only the selected target and wait for it to finish booting.
- Check active sessions before taking over the app, installing, or changing Android port forwards. `pnpm exec agent-device session list` can identify automation sessions. Check the selected target as well. The bundle ID and Android package are both `sh.sigo.app`. Reinstalling replaces the app on that device regardless of Metro port. Use an idle target if another session owns the selected one, following the [device ownership guidance](../../../docs/agents/acceptance.md#code--device-ownership).
- Reuse a running Metro only after matching the listener's working directory or launch arguments to this checkout's `apps/mobile`. Check the service configuration too when the user requests a specific service. Use `/status` to check readiness. On macOS, use `lsof -nP -iTCP:"$port" -sTCP:LISTEN` and `lsof -a -p "$pid" -d cwd -Fn` to inspect the listener. If the port belongs to another session or its owner is unclear, use a free port and leave the listener running.

## Reuse or build

From the repository root, run `pnpm install --frozen-lockfile` if dependencies or workspace links are missing. Run `pnpm build` when workspace build outputs are missing or stale. This applies to reuse as well as first install.

For JS/TS or styling changes, reuse an installed debug build when its native dependencies and configuration are known to be compatible. Reload if it is already attached to the correct Metro. If Metro is absent, start it in a persistent terminal or managed session with file watching enabled. For iOS Simulator or Android with port forwarding:

```sh
pnpm --filter @sigo/mobile start --localhost --port "$port"
```

Launch the installed Sigo app directly. The Expo Go QR code does not launch Sigo's native debug build.

For an iOS simulator, boot the selected UDID and launch the installed app against the chosen port:

```sh
xcrun simctl bootstatus "$udid" -b
xcrun simctl launch --terminate-running-process "$udid" sh.sigo.app \
  -RCT_jsLocation "localhost:$port"
```

For manual testing, open Device Hub on Xcode 27 or later and select that simulator. Use **Xcode > Open Developer Tool > Device Hub**, or open `Contents/Applications/DeviceHub.app` inside the selected Xcode app. On earlier Xcode versions, open the Simulator app.

On Android, inspect `adb -s "$serial" reverse --list`, add `adb -s "$serial" reverse "tcp:$port" "tcp:$port"` if needed, and open Sigo on that device. If the app uses the wrong Metro address, set **Debug server host & port for device** to `127.0.0.1:<port>` in the dev menu and reload. With `agent-device`, set the address and relaunch in one command:

```sh
pnpm exec agent-device open sh.sigo.app --platform android --serial "$serial" \
  --metro-host 127.0.0.1 --metro-port "$port" --relaunch --no-test-ime --session "$session"
```

For a physical iPhone, start Metro with `--lan` and use **Configure Bundler** in the app's dev menu to select a Mac address and port reachable from the phone.

Build and install on first use, after native dependencies or configuration change, or when the installed build's compatibility cannot be established. Use the package scripts so Ghostty preparation runs before Expo:

```sh
pnpm --filter @sigo/mobile ios --device "$udid" --port "$port"
pnpm --filter @sigo/mobile android --device "$device_name" --port "$port"
```

Run only the command for the selected platform. For a physical iPhone, resolve the device name or identifier with `xcrun devicectl list devices`. Signing, device trust, and Developer Mode may be required.

If Expo asks for a development team when the selected UDID belongs to a simulator, cancel the prompt. Once Expo has generated the workspace and installed Pods, build explicitly for the simulator:

```sh
xcodebuild -workspace apps/mobile/ios/Sigo.xcworkspace -scheme Sigo -configuration Debug \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath apps/mobile/ios/build/run-mobile CODE_SIGNING_ALLOWED=NO
xcrun simctl install "$udid" apps/mobile/ios/build/run-mobile/Build/Products/Debug-iphonesimulator/Sigo.app
```

Start Metro and use the same `simctl launch` command as for reuse. After an Android install, confirm that the app's debug host still matches the forwarded port. If the user asks to clear Metro's cache, restart the Metro instance for this checkout with `start --clear` and reconnect the app.

## Connect the requested service

Keep the existing service selection unless the user asks to change it. To set a default for a development session, set `EXPO_PUBLIC_SIGO_SERVICE_ORIGIN` on the command that starts Metro or on the native run command that starts it. A saved service selection takes precedence, so use the app's server picker if the user requested a different service. Use a reachable HTTPS service, or `http://127.0.0.1:<service-port>` for local development. iOS Simulator can use the host's loopback. Android needs forwarding for the loopback service and relay ports. See [service selection](../../../docs/self-host.md#switching-services-on-the-sign-in-screen) for accepted addresses and how the app validates them.

## Confirm the handoff

- Confirm a JS bundle from the selected Metro reached the device and Sigo is visible and responsive on the target. Use a simulator screenshot or a device snapshot if the screen is unclear. An install or a Metro listener alone is an intermediate result.
- If the app loads the wrong changes or shows a bundle error, check the listener's checkout, app host and port, and Android port forwards before clearing cache. For a missing native module or incompatible binary, rebuild from the selected checkout. Show the concrete blocker if the app still cannot open.
- Keep the app, Metro, and any service or port forwards needed for the handoff running. Report the device, checkout, Metro port, screen reached, and any required user action.
