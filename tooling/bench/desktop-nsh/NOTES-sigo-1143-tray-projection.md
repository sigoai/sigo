# SIGO-1143 Tray Projection Cutover and NSH Upstream Evidence

Date: 2026-12-21
Ticket: SIGO-1143 (parent SIGO-1138; ADR-0093 native presentation)

## Repo-side change

- Rust `ShellStore` owns one typed latest-value `TrayProjection` (`status` plus displayed
  `TrayItemProjection` items with stable action keys). It is published through a `watch` channel
  only when the displayed status or actionable menu changes, excluding `clickedIds`, labels cache,
  and snapshot revisions/timestamps.
- `SigoComputer.trayProjection()` exposes the projection as an equality-checked NSH signal. The
  broad-snapshot `SigoComputer.traySnapshotJson()` fetch path is removed; `tray.projectionFetches`
  remains in the SIGO-1140 metrics schema and stays zero after cutover.
- `NativeTrayBridge` subscribes only to `trayProjection`, builds the native menu from the displayed
  projection items (including the update action key captured at build time), commits through
  `createNativeTrayPresenter` only when the projection signature changes, and records
  `SigoNativeMetrics.recordTrayCommit` only for real `Tray.set` commits.
- `NativeTrayBridge` mounts at the application root outside `<Window>`, so closing the last
  workbench window keeps the one NSH status item, `quitRequest` listener, Computer service
  controls, and workbench reopen action alive.

## Upstream NSH 0.10.1 evidence: equal commits still mutate AppKit

Source inspected from the pinned crates (cargo registry 0.10.1, matching `Cargo.lock` and
`apps/desktop/nsh.json`; no vendored or patched external crate):

1. `nsh-core-0.10.1/src/element/desktop.rs:1947-2002` (`set_tray`): every call decodes the menu
   into fresh handlers, increments `menus.tray_generation`, replaces stored handlers, and
   unconditionally emits `DesktopCommand::SetTray(Some(command))`. There is no comparison with the
   previously committed `Tray` (tooltip, title, menu labels/enabled state, click mode, icon).
2. `nsh-platform-macos-0.10.1/src/chrome.rs:1277` dispatches every `DesktopCommand::SetTray` to
   `tray::set`.
3. `nsh-platform-macos-0.10.1/src/tray.rs:105-168` (`set`): even when an `NSStatusItem` already
   exists, it builds a new `NSMenu` via `chrome::menu` (`chrome.rs:2074-2206` constructs fresh
   `NSMenu`/`NSMenuItem` objects), calls `replace_menu`, rewrites `menu_items`, `click`, tooltip,
   accessibility label, target/action, `sendActionOn`, and title on the status button.
4. `nsh-platform-macos-0.10.1/src/tray.rs:190-203` (`replace_menu`): for an existing menu it calls
   `removeAllItems` on both the new menu and the shown menu, then adds every new `NSMenuItem` back
   into the shown menu. An identical `Tray.set` therefore still performs AppKit menu and button
   updates and causes menu-bar redraw work.

Repo-side mitigation: the typed projection watch plus `createNativeTrayPresenter` equality gate
prevent equal-value commits from reaching `Tray.set` at all; SIGO-1140 counters and the
`desktop-native-tray-projection` E2E assert zero additional commits for equal projections and
diagnostic-only changes. The remaining framework-side improvement belongs upstream: skip
`DesktopCommand::SetTray`/AppKit mutations in `nsh-core`/`nsh-platform-macos` when the displayed
`Tray` fields are equivalent (while still rebinding handlers as needed for menu click dispatch).
This worktree does not patch or vendor NSH crates.

## Verification scope

- Rust unit tests cover semantic-change publication, diagnostic-only non-publication, and updater
  action projection (`menu_bar.rs`, `updater.rs`).
- TSX tests cover action validation, one commit for equal projections/diagnostic revisions, and
  displayed-menu action dispatch during menu updates (`NativeTrayBridge.test.tsx`).
- The packaged Desktop Gate 10 before/after benchmark run and an isolated upstream AppKit
  instrumentation reproduction were not executed in this worktree session because no packaged
  automation app or fixed quiet reference runner was available; run `gate10` on the reference
  runner and record the candidate/package-bound evidence per ADR-0093.
