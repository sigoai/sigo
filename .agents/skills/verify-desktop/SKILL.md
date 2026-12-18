---
name: verify-desktop
description: Launch or verify the Sigo Electron desktop workbench against an isolated `herdr-core` (local core discovery, terminal viewing, takeover, layout editing, window close/reopen recovery) or run local `pnpm dev:desktop`. Use after changing `apps/desktop`, native Electron shell features (titlebar, native menus/shortcuts, tray, preload bridges), desktop entrypoints, or local core discovery, or when previewing a branch locally. Mark native checks unverified if no GUI session is available.
---

# Desktop Startup & Targeted Verification

`apps/desktop` hosts the Web build via the custom `sigo-local://workbench/` protocol, which serves pages and static files only: every `/api/*` path returns `404` with no HTTP-to-RPC forwarding bridge ([ADR-0083](../../../docs/adr/0083-desktop-single-unix-socket-convergence.md)). The main process calls the single per-computer Rust Host daemon ([ADR-0014](../../../docs/adr/0014-one-environment-service-per-computer.md)) with typed Protobuf RPCs over one Unix socket, and the renderer reaches it through a single `MessagePort` bridged onto that same connection. If a CLI `sigo daemon run` Host daemon is already running, Desktop connects to it instead of spawning a second instance. Remote computers use the Web relay client directly with device keys in Electron session partition `persist:sigo-workbench`.

Shared isolation, evidence, and cleanup rules live in [docs/agents/acceptance.md](../../../docs/agents/acceptance.md).

## 1. Prerequisites

```sh
node --version                              # match .nvmrc major version
pnpm --version
command -v hc && hc --version               # real herdr-core CLI
pnpm --filter @sigo/desktop exec electron --version
echo "${DISPLAY-}${WAYLAND_DISPLAY-}"       # required on Linux; unused on macOS
```

- **GUI session**: Electron requires an active desktop session (macOS login session or Linux `DISPLAY`/`WAYLAND_DISPLAY`). In headless SSH/CI environments, run automated non-GUI checks and mark desktop native checks `Unverified`.
- **Electron runtime**: in a fresh checkout, run `pnpm --filter @sigo/desktop exec install-electron` before running Playwright desktop tests.
- **Python 3**: required by `docs/prototypes/dual-viewer/probe.py` and `tooling/tests/direct-viewer.py`.

## 2. Build & Local Development vs. Preview

- Use `pnpm dev` for everyday Web UI work. Use `pnpm dev:desktop` (`pnpm dev --desktop --no-open`, optionally with `--dev-core` or `--isolated`) when changing Electron shell features (titlebar, native menus/shortcuts, tray, window lifecycle). `pnpm dev:desktop` isolates userData under `.scratch/dev/electron`.
- Agents needing a signed-in Desktop use `pnpm dev:desktop --agent` (add `--dev-core` or `--isolated`): it signs in with `SIGO_TOKEN` (a personal access token from the shell or the worktree's `.env.local`) against staging, or `SIGO_SERVICE_ORIGIN` when set, links this worktree as its own computer, and prints one `READY service=… account=<account id> cdp=…` line (the account id, never the email); attach to the `cdp` endpoint for automation. Missing or rejected tokens exit non-zero. See the `worktree` skill for setup. Unpackaged only; never point it at production.
- For built production artifacts:

  ```sh
  pnpm install --frozen-lockfile
  pnpm build
  pnpm --filter @sigo/desktop start
  ```

  Always run `pnpm build` first so `@sigo/web/assets` exists. Never use `pnpm --filter @sigo/desktop start` for acceptance evidence—use Section 3's isolated core.

### Previewing a Branch Locally

To preview a branch against the developer's daily core without colliding with the daily Sigo Electron profile, launch with an isolated `--user-data-dir`:

```sh
pnpm build
SIGO_PREVIEW_DIR="$PWD/.scratch/preview-electron"
mkdir -p "$SIGO_PREVIEW_DIR"
SIGO_ELECTRON=$(node -p "require('./apps/desktop/node_modules/electron')")
env -u HC_SOCKET -u SIGO_DEV_WEB_ORIGIN -u SIGO_DEV_USER_DATA \
  open -n -a "${SIGO_ELECTRON%/Contents/MacOS/Electron}" \
  --stdout "$SIGO_PREVIEW_DIR/desktop.log" --stderr "$SIGO_PREVIEW_DIR/desktop-error.log" \
  --args "$PWD/apps/desktop" --user-data-dir="$SIGO_PREVIEW_DIR"
```

Confirm the process owns a visible window before reporting launch success (inspect `$SIGO_PREVIEW_DIR/desktop-error.log` on failure). On Linux, run `./apps/desktop/node_modules/.bin/electron "$PWD/apps/desktop" --user-data-dir="$SIGO_PREVIEW_DIR"` directly in a persistent terminal. Quit the preview window with Cmd+Q when done.

## 3. Isolated Core & Local Discovery

Start the isolated core and an extra terminal per [docs/agents/acceptance.md](../../../docs/agents/acceptance.md):

```sh
ROOT=$(bash tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
hc run --bg --no-parent --no-notify --name other-terminal /bin/sleep 120
```

Local core resolution order (`contexts/environment/src/infrastructure/core-source.ts`):

1. Explicit `HC_SOCKET` (must be an absolute path).
2. Persisted user selection in `$SIGO_STATE_DIR/environment.sqlite` (stays pinned even if offline so the user can choose another socket).
3. Local scan of `$XDG_RUNTIME_DIR/herdr-core/*.sock` (excluding `.holder.`) and `$XDG_STATE_HOME/herdr-core/<name>/<name>.sock`, filtered by `HC_SESSION` if set.

Launch Electron with `HC_SOCKET` unset and an isolated `--user-data-dir` to test automatic local core discovery:

```sh
bash tooling/accept/isolated-core.sh desktop "$ROOT"
```

## 4. Targeted Verification Checkpoints

1. **Local discovery**: skip sign-in on first-run onboarding to stay local-only; verify `acceptance-probe` and `other-terminal` appear while signed out (offline works).
2. **Viewing**: open `acceptance-probe`; confirm attention-based takeover resizes `grid` while `keys` stays empty and local scrolling does not alter `grid`.
3. **Takeover**: verify window focus, tab switching, and reconnect trigger attention takeover without emitting input bytes; hidden background panes do not steal control ([ADR-0016](../../../docs/adr/0016-size-follows-attention.md)).
4. **Input & CJK**: press Enter on the terminal viewport, type ASCII + Enter, paste `你好` + Enter (`e4bda0e5a5bd0d`), press `Shift+Escape` to exit input mode, and confirm exact probe `keys` and constant `pid`. Verify real OS IME composition separately.
5. **Layout**: create projects/tabs and split/close panes; verify core layout persists across switches.
6. **Direct CLI interop**: connect via `hc attach <address>` (or `tooling/tests/direct-viewer.py`) and confirm CLI input/resize works without showing `<Device> just typed` in Desktop.
7. **Window close & reopen**: close the window (restore from Dock on macOS or relaunch on Linux; if verifying tray restoration, restore specifically from the tray menu), verify layout and running terminal recover with unchanged `pid` and no extra `keys`.

For final acceptance, also exercise the four ADR-0083 checkpoints on the isolated `daemon.sock`: the full workbench workflow (terminal with CJK input, Files, Chat, Inbox, Bots, `ModelAccess`, `Routines`, `Connectors`) while `sigo-local://workbench/api/*` returns `404` and no loopback socket or `local-credential.json` is read; `EnvironmentService/PrepareRestart` seamless recovery in `< 100 ms` with zero lost or duplicated terminal bytes and no offline flash; offline `daemon-health.json` recovery plus non-blocking `HelloResponse.degraded` display in `This computer` Settings; and an isolated Live Preview window on its `previewOrigin`. Drive setup and assertions through typed Protobuf helpers and `desktopWorkbench.daemon` (`daemon.state()` / `onDaemonStateChange`), never through page `fetch("/api/...")` (which always returns `404`) or `/api/*` forwarding.

## 5. Automated Desktop Verification Commands

```sh
# Full desktop + real core spec
pnpm build:e2e
SIGO_TEST_DESKTOP=1 SIGO_TEST_HC="$(command -v hc)" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts desktop.spec.ts

# Tab / Space switching suite (when touching prewarm, canvas caching, or scene handoff)
pnpm build:e2e && SIGO_TEST_DESKTOP=1 SIGO_TEST_HC="$(command -v hc)" pnpm test:desktop:switch
```

Additional focused suites: `desktop-host-daemon.spec.ts` (account login + Host daemon lifecycle), `desktop-cli-host-daemon.spec.ts` (single-instance CLI/Desktop handoff), `desktop-devices.spec.ts` (Account & Devices settings), `desktop-handoff.spec.ts` (powerMonitor lock/unlock handoff), and `spaces-by-computer.spec.ts` (multi-core sidebar grouping).

If `SIGO_TEST_DESKTOP=1` is omitted, desktop specs skip—never report skipped specs as passed.

## 6. Evidence & Cleanup

Save evidence in `<primary-checkout>/.scratch/<task>/` (verdict, `git rev-parse HEAD`, `hc --version`, Electron version, GUI session type, core socket, probe JSON before/after, screenshots via `screencapture -x` on macOS or native screenshot tool on Linux, unverified items, and cleanup summary).

Clean up only this run:

```sh
bash tooling/accept/isolated-core.sh down "$ROOT"
unset HOME HC_SESSION HC_SOCKET XDG_RUNTIME_DIR XDG_CONFIG_HOME \
  XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME SIGO_STATE_DIR
```

Never run `pkill Electron`, `pkill Sigo`, or `pkill hc`.

## 7. Failure Diagnosis & Unverified Scope

- **Spec skipped**: ensure both `SIGO_TEST_DESKTOP=1` and `SIGO_TEST_HC="$(command -v hc)"` are set in a GUI session.
- **Blank window or `ERR_FAILED` on `sigo-local://`**: run `pnpm build` from repo root so both `apps/web/dist` and `apps/desktop/dist` exist.
- **Daily core appears in list**: verify temporary `HOME`/`XDG_*`/`SIGO_STATE_DIR` reached Electron.
- Explicitly note unverified areas when not tested: Windows, Linux GUI (if tested on macOS), signed DMG packaging (see `package-desktop`), live OAuth/OS deep links, and multi-core switching.
