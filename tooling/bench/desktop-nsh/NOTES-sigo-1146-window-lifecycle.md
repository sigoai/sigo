# SIGO-1146 Window Lifecycle, Hidden/Minimized Release, Sleep/Wake Reopen

Date: 2026-12-21
Ticket: SIGO-1146 (parent SIGO-1138; ADR-0093 demand and process lifetime)

## Repo-side change

- Added `WindowDemand` (`apps/desktop/ext/sigo-native/src/window.rs`), the single owner of
  workbench window demand shared by native controllers. `ComputerSnapshot.windowOpen` mirrors
  it into the already-subscribed Computer projection so TSX startup does not add a blocking
  native roundtrip; `SigoWindow.setOpen()` updates it from `<Window onOpenChange>`, tray reopen,
  Dock `reopen`, and automation. `SigoWindow.open()` still exposes the latest-value demand
  signal, and `SigoWindow.lifecycle()` (automation `window.lifecycle`) reports `open`,
  release/reopen counts, and active window-only work leases.
- `App.tsx` now drives `<Window open>` from both the app root signal and the mirrored
  `computerSnapshot().windowOpen`, and registers `SigoWindow.setOpen()` on close/reopen. The app root, shortcuts bootstrap, and
  app-owned NSH status item stay mounted while the workbench window is closed. `--hidden` /
  `SIGO_DESKTOP_START_HIDDEN` starts with window demand closed and opens on activation.
- Closing the last window releases window-only work:
  - `TerminalSession::close_streams()` closes both rev-7 stream lanes while preserving mounted
    `TerminalPane` instances, VT state, and resume cursors; reopen calls `reconnect_on` and
    resumes from the saved cursor/snapshot before interaction.
  - `LayoutController` cancels the `LayoutClient` subscription and 50 ms metadata coalesce task;
    reopen reattaches the connected core and publishes the latest layout.
  - `ShellProjectionController` pauses its shell/account, computers, layout-scene, core streams
    (directory/inbox/bots), and 16 ms frame coalesce ticker; reopen reopens streams from current
    state.
  - `InboxController`, `HandoffController`, `ComputersManager` remote Relay watchers/clients,
    and Web surface shortcut pushes pause on window close and resume on reopen.
  - The environment connection and Daemon Host supervision remain resident for the menu/tray and
    service controls, so the system-managed Host daemon continues serving clients and `herdr-core`
    keeps owning terminal sessions.
- Pane render threads park on hidden tabs, occlusion, and minimize via existing AppKit
  observation; visibility transitions now wake the park loop in both directions, removed windows
  and minimized states are checked before acquiring a drawable, and frame enqueue rechecks
  effective visibility. Health/minimize automation hooks (`window.minimize`, `window.restore`)
  make the hidden-frame gates verifiable.

## Verification scope

- Rust unit tests cover `WindowDemand` transitions/leases and render-thread visibility wakeups.
- Packaged automation E2E `tooling/tests/desktop-native-window-lifecycle.spec.ts` against an
  isolated real `herdr-core`, managed Host daemon, and packaged `Sigo.app` covers:
  - closing the last window releases all window-only work leases and joins pane render threads,
    keeps tray/menu and the Host daemon alive, and reopens via the tray action with restored
    subscriptions, same core PTY process, and current terminal content;
  - minimized output updates VT while `renderCount` stays at zero, restore draws current state,
    and sleep/wake + close/activate reopen remains interactive.
- Existing packaged tests (`desktop-native-smoke`, `desktop-native-tray-projection`, local
  terminal specs) remain the reference for focused key-to-pixel and background pacing/throughput
  gates; the five-minute Gate 10 benchmark on a quiet reference runner was not run here.
- OS-level hardware sleep/wake notifications were not exercised on physical hardware; the
  existing `core.power` seam and app-level `NSWorkspace` observer path are covered/unverified as
  noted in the final report.

## Review follow-up

- `WindowDemand` now counts duplicate work leases by label so dropping an older lease cannot
  erase a newer lease with the same label; `WindowWorkLease` and the shared `WindowWorkGate`
  (open-park/work-lease + cancel-safe close wait) replace duplicated watcher boilerplate in
  projection/handoff/inbox/web-surface/computer tasks. Unused non-lease work mutation helper was
  removed.
- `desktop-closed-mobile-connected` closes the last workbench window while keeping Desktop
  running menu-only and holds a real trusted-device encrypted Relay/account protocol fixture
  channel; evidence records the fixture limitation honestly (not the native Mobile binary).
