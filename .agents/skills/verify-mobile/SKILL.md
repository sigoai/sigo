---
name: verify-mobile
description: Verify the Sigo native iOS or Android app on simulators, emulators, or physical devices - checking account access, terminal viewing, implicit takeover, input/CJK/IME, rotation, and system navigation with screenshots and real-core PTY probe evidence. Supports `agent-device` as well as standard Xcode Simulator (`xcrun simctl`) and Android (`adb`) workflows. Use `ship-mobile` for APK/iOS packaging and distribution.
---

# Mobile Targeted Verification

Shared iOS and Android verification loop (`open → act → read back & assert → capture evidence → close`). Isolated core, local account service, evidence format, and cleanup conventions live in [docs/agents/acceptance.md](../../../docs/agents/acceptance.md).

## Prerequisites & Platform References

Load only the references needed for your task:

- **iOS simulator / device**: [references/ios.md](references/ios.md)
- **Android emulator / device**: [references/android.md](references/android.md)
- **Account switching, approvals, QR add-phone, multi-computer Inbox, or push**: [references/account-scenarios.md](references/account-scenarios.md)

Verify shared mobile changes on both platforms; focus platform-specific changes on the affected OS. Mark missing devices, signing, HTTPS, IME, or push credentials explicitly as `Unverified` (remember `apps/mobile` currently lacks `eas.json`, `googleServicesFile`, and APNs/FCM push credentials).

### Device Automation Options

- **Pinned `agent-device` CLI** (`pnpm exec agent-device`, installed in root `devDependencies`; see [command docs](https://github.com/callstack/agent-device/blob/main/website/docs/docs/commands.md)): provides accessibility snapshots, structured taps/fills, screenshots, logs, and screen recording across iOS and Android.
- **Standard open-source / platform-native alternatives**: if `agent-device` is unavailable or you prefer platform tools directly, drive simulators/devices interactively with Xcode Simulator + `xcrun simctl` (`boot`, `openurl`, `io screenshot`, `launch`) on iOS, or Android Emulator + `adb` (`reverse`, `shell input`, `exec-out screencap -p`, `logcat`) on Android, paired with the same real-core PTY probe (`$ROOT/probe.sock`).

## 1. Check Ownership & Prepare Environments

Use **two shells**:

1. **Device/Metro shell** (original `HOME`): runs device commands, builds, and Metro so `agent-device` / Xcode / `adb` daemons stay unified under your normal `HOME`.
2. **Isolated-core shell**: runs `isolated-core.sh up` and `mobile-account-site.ts` with temporary `HOME`/XDG.

Before installing, verify no other session owns the target device (`pnpm exec agent-device session list`, `adb devices`, or `xcrun simctl list devices booted`) because installing `sh.sigo.app` overwrites any existing install regardless of Metro port.

```sh
# In device/Metro shell
export DEVICE_SESSION=sigo-<task>-<platform>
export EVIDENCE=<abs-path-under-primary-checkout-.scratch>
mkdir -p "$EVIDENCE"
```

In the isolated-core shell (after `pnpm build:e2e` at repo root):

```sh
ROOT=$(bash tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
MOBILE_SERVICE_PORT=8788 WEB_PORT=0 node tooling/tests/mobile-account-site.ts > "$ROOT/site.log" 2>&1 &
SITE_PID=$!
```

In the device/Metro shell, build and install from the exact checkout under test:

```sh
EXPO_PUBLIC_SIGO_SERVICE_ORIGIN=http://127.0.0.1:8788 \
  pnpm --filter @sigo/mobile ios --device <UDID> --port 8083
# For Android, use `android --device <Expo device name> --port 8083` and configure `adb reverse` per references/android.md
```

Use Metro reload for JS-only edits; rebuild natively when native code, dependencies, or generated projects change.

## 2. Launch Session & Interact

With `agent-device`:

```sh
pnpm exec agent-device open sh.sigo.app --platform ios --udid <UDID> \
  --metro-port 8083 --foreground --session "$DEVICE_SESSION"
# Android (pass --no-test-ime when verifying real soft keyboard / IME layout):
pnpm exec agent-device open sh.sigo.app --platform android --serial <serial> \
  --metro-port 8083 --no-test-ime --foreground --session "$DEVICE_SESSION"
```

Drive actions using refs/IDs/labels from fresh `snapshot -i` output (for example `press`, `fill`, `wait text`), or drive interactively via Simulator/Emulator UI. Sign in via `Continue with GitHub` (local stub), open the online computer under `My computers`, and open `acceptance-probe`.

## 3. Targeted Verification Scenarios

Always verify input and PTY dimensions against `$ROOT/probe.sock` (`{pid, grid, keys}`), never screenshots alone. Per `apps/mobile/src/terminal-observer.tsx`, editing a reply draft does **not** take control; sending a reply implicitly takes control, and iPad direct-input views take control on keypress.

### Viewing & Text Panel

- Open `acceptance-probe` and wait for screen output and `Read screen text` to become ready.
- Confirm there is no standalone "Take control" button and no `read-only` label.
- Confirm `keys` stays empty, `pid` stays unchanged, and opening/panning while observing does not resize core's `grid`.
- Open the selectable screen-text panel, return, and confirm the terminal remains intact. (VoiceOver/TalkBack speech must be tested directly rather than inferred from the a11y tree.)

### Draft, Implicit Takeover & CJK Input

1. Enter multi-line text (`中文`, newline, `第二行`) in the reply draft; confirm Enter inserts a newline only and probe `keys` remains unchanged before sending.
2. Tap `Send reply` (implicit takeover + PTY resize + submit); verify `pid` is unchanged, `grid` matches visible dimensions, and `keys` appends `e4b8ade696870de7acace4ba8ce8a18c0d` (`中文\r第二行\r`).
3. Real OS IME candidate confirmation must not submit early (note: automated `fill` verifies UTF-8 transport, not IME candidate UX).
4. On failed or ambiguous send, confirm draft text is preserved and inspect probe before retrying.

### Rotation, Keyboard & Multi-Device Handoff

- While holding control, rotate and toggle the soft keyboard; wait past the 150ms resize debounce and verify `grid` updates while controls remain usable. While not holding control, layout changes must not steal control back.
- Have a second client type in the same terminal; verify mobile displays the takeover notice while preserving draft text, and sending again reclaims control with exact ordered bytes and constant `pid`.
- Test Android system back and cold-start restoration per [references/android.md](references/android.md) and iOS rotation/deep links per [references/ios.md](references/ios.md).

## 4. Common Failures

| Symptom                           | Check First                                        | Action                                                                |
| --------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------- |
| Stuck on "Opening terminal..."    | Metro, `site.log`, device reachability             | Verify `127.0.0.1` + `adb reverse` on emulator, or HTTPS on device    |
| Device revoked message            | `sigo devices` revoked section on host             | Run `sigo devices restore <id>` and reopen from `My computers`        |
| Stale terminal link               | Whether terminal is still alive in core            | Return to `My computers`, refresh catalog, and reopen                 |
| 409 on send/takeover              | Another client holds control                       | Check status and retry intentionally; never assume concurrent success |
| `grid` unchanged after rotation   | Whether mobile holds control + 150ms debounce      | Only the controlling client resizes PTY                               |
| No lock-screen push/Live Activity | Missing push credentials / `eas.json` / project ID | Mark `Unverified` due to missing credentials; do not spoof with stubs |

## 5. Evidence & Cleanup

Capture screenshots, logs, and probe snapshots into `$EVIDENCE` (primary checkout `.scratch/`) before tearing down `$ROOT`:

```sh
pnpm exec agent-device screenshot "$EVIDENCE/01-terminal.png" --session "$DEVICE_SESSION"
pnpm exec agent-device logs start --session "$DEVICE_SESSION"
pnpm exec agent-device logs path --session "$DEVICE_SESSION"
pnpm exec agent-device logs stop --session "$DEVICE_SESSION"
pnpm exec agent-device close --session "$DEVICE_SESSION"
```

(Or capture with `xcrun simctl io <UDID> screenshot` / `adb exec-out screencap -p` and `adb logcat -d` when using native platform tools.)

Copy `site.log`, `probe-run.json`, and probe JSON snapshots to `$EVIDENCE`, restore any modified device settings and `adb reverse` mappings, stop only your Metro and simulator instances, then tear down `$SITE_PID` and run `bash tooling/accept/isolated-core.sh down "$ROOT"`. Do not uninstall the app or wipe unrelated device data.
