---
name: verify-desktop
description: Launch or verify the Sigo native macOS desktop workbench (`apps/desktop`) against an isolated `herdr-core` (local core discovery, terminal viewing, takeover, layout editing, window close/reopen recovery) or run local `pnpm dev:desktop`. Use after changing `apps/desktop`, native shell features (titlebar, native menus/shortcuts, menu bar tray, Web surface carrier), desktop entrypoints, or local core discovery, or when previewing a branch locally. Mark native checks unverified if no GUI session is available.
---

# Desktop Startup & Targeted Verification

`apps/desktop` is the native macOS desktop workbench built on NSH + Rust (`sigo-native`, Ghostty/Metal terminals, and embedded `WKWebView` Web surface on `sigo-app://web/` per [ADR-0087](../../../docs/adr/0087-native-desktop-workbench-on-nsh.md)). Native code calls the single per-computer Rust Host daemon ([ADR-0014](../../../docs/adr/0014-one-environment-service-per-computer.md), [ADR-0083](../../../docs/adr/0083-desktop-single-unix-socket-convergence.md)) with typed Protobuf RPCs over one Unix socket (`daemon.sock`). If a CLI `sigo daemon run` Host daemon is already running, Desktop connects to it instead of spawning a second instance. Remote computers use the native Relay peer pool directly, and account-scoped Web surface data stays isolated per Account in `WKWebsiteDataStore`.

Shared isolation, evidence, and cleanup rules live in [docs/agents/acceptance.md](../../../docs/agents/acceptance.md).

## 1. Prerequisites

```sh
node --version                              # match .nvmrc major version
pnpm --version
command -v hc && hc --version               # real herdr-core CLI
node apps/desktop/scripts/nsh-cli.mjs --version  # NSH >= 0.10.1
```

- **GUI session**: Packaging and running `Sigo.app` interactively requires a macOS login GUI session. In headless SSH/CI environments, run headless `pnpm --filter @sigo/desktop test:nsh` and Rust `cargo test`, and mark native GUI checks `Unverified`.
- **NSH runtime**: `apps/desktop/nsh.json` `"nsh"` pins the exact version (`=0.10.1`; `node apps/desktop/scripts/nsh-cli.mjs version` prints it). `apps/desktop/scripts/nsh-cli.mjs` resolves `nsh` from `NSH_BIN`, `~/.cache/sigo-nsh/nsh-v0.10.1/bin/nsh` (the path `cargo install --locked nsh-cli --version =0.10.1 --root ~/.cache/sigo-nsh/nsh-v0.10.1` produces; CI installs it with the `setup-nsh` composite action), or `PATH`.
- **UI primitives & theme**: Desktop styling uses `apps/desktop/theme.json` (generated from `@sigo/design-tokens`) and `apps/desktop/src/ui/` (wrapping `nsh/base`, `<Icon>`, `<AgentMark>`, `popupMenu`, `setApplicationMenuThrottled`, and `showAlertDialog`).
- **Python 3**: required by `docs/prototypes/dual-viewer/probe.py` and `tooling/tests/direct-viewer.py`.

## 2. Build & Local Development vs. Preview

- Use `pnpm dev` for everyday Web UI work. Use `pnpm --filter @sigo/desktop dev` (or `node apps/desktop/scripts/nsh-cli.mjs run`) when iterating on native NSH Desktop shell features (`apps/desktop/src`, `apps/desktop/src/ui`, `apps/desktop/ext/sigo-native`).
- When an NSH build recompiles far more than you edited (third-party crates such as `aws-lc-sys` or `libsqlite3-sys` with no dependency change), rerun it with `SIGO_NSH_WHY_REBUILD=1`, for example `SIGO_NSH_WHY_REBUILD=1 node apps/desktop/scripts/nsh-cli.mjs run`. NSH then runs verbose and cargo logs each rebuilt unit: `fingerprint dirty for` names the changed file, environment variable or dependency, and `fingerprint error for` marks a unit with no previous build (a new feature set, profile or version). For plain `cargo` loops in the root workspace, set `CARGO_LOG` to the value of `WHY_REBUILD_CARGO_LOG` in `nsh-cli.mjs` directly.
- Run headless TSX component and trace checks with:

  ```sh
  pnpm --filter @sigo/desktop test:nsh
  node apps/desktop/scripts/nsh-cli.mjs test --trace
  ```

- Build a release or automation-enabled `Sigo.app` bundle:

  ```sh
  pnpm exec turbo run build:desktop --filter=@sigo/web
  pnpm --filter @sigo/desktop package:mac
  pnpm --filter @sigo/desktop package:automation
  ```

  `package:automation` stages `apps/desktop` with `sigo-native` feature `automation` enabled so `sigo.automation.v1` probes (`test.menu.snapshot`, `test.menu.select`, `test.confirmDialog`, `test.quitDialog`, `test.tray`) are available without altering release `apps/desktop/nsh.json`.

### Previewing a Branch Locally

Build and launch the packaged `Sigo.app` against an isolated core or state directory so it never collides with your daily Sigo profile:

```sh
pnpm --filter @sigo/desktop package:mac
open -n apps/desktop/.nsh/out/release/Sigo.app
```

Confirm the process owns a visible window before reporting launch success. Quit the preview window with Cmd+Q when done.

## 3. Isolated Core & Local Discovery

Start the isolated core and an extra terminal per [docs/agents/acceptance.md](../../../docs/agents/acceptance.md):

```sh
ROOT=$(bash tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
hc run --bg --no-parent --no-notify --name other-terminal /bin/sleep 120
```

Local core resolution order (`crates/sigo-daemon/src/core_manage.rs`):

1. Explicit `HC_SOCKET` (must be an absolute path).
2. Persisted user selection in `$SIGO_STATE_DIR/environment.sqlite` (stays pinned even if offline so the user can choose another socket).
3. Local scan of `$XDG_RUNTIME_DIR/herdr-core/*.sock` (excluding `.holder.`) and `$XDG_STATE_HOME/herdr-core/<name>/<name>.sock`, filtered by `HC_SESSION` if set.

Launch the packaged `Sigo.app` with `HC_SOCKET` unset and an isolated `SIGO_STATE_DIR` to test automatic local core discovery:

```sh
bash tooling/accept/isolated-core.sh desktop "$ROOT"
```

## 4. Targeted Verification Checkpoints

1. **Local discovery**: skip sign-in on first-run onboarding to stay local-only; verify `acceptance-probe` and `other-terminal` appear while signed out (offline works).
2. **Viewing**: open `acceptance-probe`; confirm attention-based takeover resizes `grid` while `keys` stays empty and local scrolling does not alter `grid`.
3. **Takeover**: verify window focus, tab switching, and reconnect trigger attention takeover without emitting input bytes; hidden background panes do not steal control ([ADR-0016](../../../docs/adr/0016-size-follows-attention.md)).
4. **Input & CJK**: press Enter on the terminal viewport, type ASCII + Enter, paste `你好` + Enter (`e4bda0e5a5bd0d`), press `Shift+Escape` to exit input mode, and confirm exact probe `keys` and constant `pid`. Verify real OS IME composition separately.
5. **Layout**: create projects/tabs and split/close panes; verify core layout persists across switches.
6. **Direct CLI interop**: connect via `hc attach <address>` and confirm CLI input/resize works without showing `<Device> just typed` in Desktop.
7. **Window close & reopen**: close the window (restore from the Dock; if verifying menu bar restoration, restore specifically from the menu bar menu), verify layout and running terminal recover with unchanged `pid` and no extra `keys`.

For final acceptance, also exercise the four ADR-0083 checkpoints on the isolated `daemon.sock`: the full workbench workflow (native Metal terminal with CJK/IME input, Files, Chat, Inbox, Bots, `ModelAccess`, `Routines`, `Connectors`) over Unix socket RPCs with no daemon loopback HTTP listener; `EnvironmentService/PrepareRestart` seamless recovery in `< 100 ms` with zero lost or duplicated terminal bytes and no offline flash; offline `daemon-health.json` recovery plus non-blocking `HelloResponse.degraded` display in `This computer` Settings; and an isolated Live Preview window on its `previewOrigin`. Drive setup and assertions through typed Protobuf helpers and the native automation surface (`tooling/tests/desktop-native-fixture.ts`), never through loopback HTTP `/api/*` forwarding.

## 5. Automated Desktop Verification Commands

Desktop specs are `tooling/tests/desktop-native-*.spec.ts`, tagged `@desktop-native` and run only by the `desktop-native` Playwright project on Apple Silicon macOS. They launch the automation app from `SIGO_TEST_NATIVE_DESKTOP_APP`, or build it with `pnpm --filter @sigo/desktop package:automation`.

```sh
# All Desktop specs against a real isolated core
pnpm build:e2e
SIGO_TEST_HC="$(command -v hc)" pnpm test:e2e --project=desktop-native

# The smoke spec CI runs in .github/workflows/desktop-e2e.yml
pnpm test:e2e --project=desktop-native --forbid-only desktop-native-smoke.spec.ts

# The same specs with their windows on screen (they take the keyboard)
SIGO_TEST_SHOW_WINDOWS=1 pnpm test:e2e --project=desktop-native desktop-native-smoke.spec.ts

# Headless NSH unit tests (no GUI session needed)
pnpm --filter @sigo/desktop test:nsh
```

By default the specs show no window and leave the keyboard alone, so they can run while someone works on the Mac. [Acceptance](../../../docs/agents/acceptance.md#real-core-vs-protocol-fixtures) lists the exceptions and what a headless run cannot prove.

Focused suites: `desktop-native-local-terminal.spec.ts` and `desktop-native-terminal-interactions.spec.ts` (terminals, takeover, input), `desktop-native-workbench-layout.spec.ts` (tabs, splits, Peek, resize), `desktop-native-host-daemon.spec.ts` (managed Host daemon, planned restart, login item), `desktop-native-account.spec.ts` (sign-in), `desktop-native-handoff.spec.ts`, `desktop-native-cross-computer.spec.ts`, and `desktop-native-web-surface.spec.ts` (`sigo-app://web` surfaces).

Outside Apple Silicon macOS the specs skip; never report skipped specs as passed.

## 6. Evidence & Cleanup

Save evidence in `<primary-checkout>/.scratch/<task>/` (verdict, `git rev-parse HEAD`, `hc --version`, `nsh --version`, GUI session type, core socket, probe JSON before/after, screenshots via `screencapture -x` on macOS, unverified items, and cleanup summary).

Clean up only this run:

```sh
bash tooling/accept/isolated-core.sh down "$ROOT"
unset HOME HC_SESSION HC_SOCKET XDG_RUNTIME_DIR XDG_CONFIG_HOME \
  XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME SIGO_STATE_DIR
```

Never run `pkill Sigo` or `pkill hc`.

## 7. Failure Diagnosis & Unverified Scope

- **Spec skipped**: run on Apple Silicon macOS in a GUI session with `--project=desktop-native`, and set `SIGO_TEST_HC="$(command -v hc)"` for real-core specs.
- **Blank Web surface**: run `pnpm exec turbo run build:desktop --filter=@sigo/web` before `pnpm --filter @sigo/desktop package:automation` so `web-dist` is bundled into `Sigo.app`.
- **Daily core appears in list**: verify temporary `HOME`/`XDG_*`/`SIGO_STATE_DIR` reached `Sigo.app`.
- Explicitly note unverified areas when not tested: signed DMG packaging (see `package-desktop`), live OAuth/OS deep links, and multi-core switching.
