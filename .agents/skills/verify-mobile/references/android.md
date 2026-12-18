# Android Build & Device Notes

Invoked from [verify-mobile](../SKILL.md). Use `agent-device` (or standard `adb` / Android Emulator controls) for interactions and `adb` for port forwarding and system-level logs/settings.

## Ownership & Lock

Follow [docs/agents/acceptance.md#code--device-ownership](../../../../docs/agents/acceptance.md#code--device-ownership) for the per-device lock, `agent-device` claim, and cleanup rules before starting an emulator, installing, forwarding ports, or driving this device.

## Prerequisites & Devices

Verify JDK 17, Android SDK, NDK, and CMake per build output:

```sh
export ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
adb devices -l
emulator -list-avds
```

Always target a specific device with `adb -s <serial>` and `--serial <serial>`. Never kill a shared `adb` server blindly if other sessions may be using it.

```sh
emulator -avd <chosen-avd> &
adb -s <serial> wait-for-device
pnpm --filter @sigo/mobile android --device "<Expo device name>" --port <metro-port>
```

Note that Expo's `--device` expects the AVD name (`adb -s <serial> emu avd name`) or device model name rather than the `adb` serial. Physical devices require USB debugging and a reachable HTTPS service origin.

## Service & Metro Port Forwarding

Forward only the ports needed for this run (inspect existing forwards first):

```sh
adb -s <serial> reverse --list
adb -s <serial> reverse tcp:<service-port> tcp:<service-port>
adb -s <serial> reverse tcp:<metro-port> tcp:<metro-port>
```

If a debug build falls back to port 8081, open Dev Settings (`adb -s <serial> shell input keyevent 82`) and set `Debug server host & port for device` to `127.0.0.1:<metro-port>`, then reload. Re-verify `adb reverse` after reinstalling the app. If Chrome displays a first-run consent prompt in the emulator, confirm it interactively or record it as an environment blocker rather than an app defect.

## System Back & Navigation Modes

- Inside the selectable screen-text panel, send Back (`pnpm exec agent-device back --session "$DEVICE_SESSION" --settle` or `adb -s <serial> shell input keyevent 4`) and confirm the panel closes while the terminal stays open with zero extra probe bytes.
- From the root screen, verify system back exits the app, then relaunch with `adb -s <serial> shell monkey -p sh.sigo.app -c android.intent.category.LAUNCHER 1` and verify sign-in state, last terminal, and unsent draft restore cleanly.
- Only toggle 3-button vs. gesture navigation when required by the test plan; record original overlay, `navigation_mode`, and rotation settings first and restore them during cleanup:

```sh
adb -s <serial> shell cmd overlay list
adb -s <serial> shell settings get secure navigation_mode
adb -s <serial> shell cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton
adb -s <serial> shell settings put secure navigation_mode 0
# Gesture navigation: com.android.internal.systemui.navbar.gestural with navigation_mode 2
```

## Rotation, Logs & Cleanup

```sh
adb -s <serial> shell settings get system accelerometer_rotation
adb -s <serial> shell settings get system user_rotation
adb -s <serial> shell settings put system accelerometer_rotation 0
adb -s <serial> shell settings put system user_rotation 1
adb -s <serial> logcat -d -v threadtime > "$EVIDENCE/android-logcat.txt"
```

Record test timestamps and app PID alongside logcat output (do not clear global logcat on shared devices). On cleanup, close only your own `agent-device` session first, then remove only the `adb reverse` mappings you added, restore recorded rotation and navigation-mode values, run `adb -s <serial> emu kill` only if this run started the emulator, and release your per-device lock token per [docs/agents/acceptance.md#code--device-ownership](../../../../docs/agents/acceptance.md#code--device-ownership).

## Common Failures

| Symptom                                     | Check First                        | Action                                                              |
| ------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------- |
| Missing SDK / NDK                           | `ANDROID_HOME` and Gradle error    | Install missing SDK/NDK components; never commit `local.properties` |
| Cannot reach `127.0.0.1` after install      | `adb reverse --list`               | Re-apply port forwards after every reinstall                        |
| RedBox `Unable to load script` on port 8081 | Debug host vs. Metro port mismatch | Free 8081 or update Debug server host in Dev Settings               |
| `Could not find device with name`           | Passed `adb` serial to Expo        | Pass AVD name or model to Expo; reserve serial for `adb -s`         |
| Back exits app immediately                  | Whether text panel was open        | Only the text panel intercepts Back; exiting from root is expected  |
