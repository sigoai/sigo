---
board: DeskSettingsGeneral
component: apps/desktop/src/settings/SettingsWindow.tsx#SettingsWindow
ticket: SIGO-1122
---

# Settings window (Native Desktop)

App-level Settings is one native macOS window (Decisions 0160, 0167 and 0180). The workbench stays mounted and usable.

## Structure

- The `settings` window is 760 by 560 points. Its width is fixed; dragging changes its height, which it keeps (`sigo.settings.height`).
- NSH places each new window over the workbench's center, within that display's work area. When the workbench is unavailable, Settings opens centered on the primary display. An open window keeps its position when focused.
- A 172-point sidebar holds the window controls and `DeskSettingsNav`. A 1-point `line` stands between it and the page. Close is enabled; minimize and zoom are disabled.
- `SettingsPageFrame` draws each page: a 52-point header with the title, a way back when the page is inside another, and one action, then the scrolling rows. The header drags the window.
- Rows, buttons and fields come from `ui/SettingsForm.tsx` and `ui/SettingsBlocks.tsx`. No cards. A 1-point `line` stands between two rows of a group: `SettingsRow` draws it above itself, except as the first child of its parent, so every row belongs in a `SettingsSection` or a `View` that holds only rows. The row under the pointer hides the lines at both its edges. Rows are 40 points, 52 with a second line; `dense` ones 34 and 48.

## Navigation and integration

- Call `openSettings()` to open the last selected section (General on first entry), or `openSettings(section)` to select a target. Both use `SigoShortcuts.setSettingsState` and increment `settingsRequest` on every open request, so repeated requests focus the same window.
- `SettingsContent` renders existing native pages with application-owned snapshot accessors. Use the supplied `onNavigateSection` or `openSettings(section)` for directed entries.
- Old section names still open the page that has their settings now (`normalizeDesktopSettingsSection`). The recovery view opens the same window.
- The main window stays sharp and usable while Settings is open (Decision 0210). `OutOfFocus` is for dialogs over the main window.
- The application root has one `SettingsWindow` presenter. Page fixtures render `SettingsContent` directly, and the Settings window fixture exercises close and reopen.
- Native automation exposes `settingsWindowSnapshot()` (RPC `window.settingsSnapshot`), reporting the real AppKit window number, bounds, content bounds, visibility, focus, and control states.

## Variants

- Pages: `general`, `appearance`, `keyboard`, `models`, `account`. `plan`, `devices` and `tokens` are inside `account`, and `add-phone` is inside `devices`. Signed out, `devices` and `tokens` open `account`.
- `pageSlots` lets a fixture put its own page in place of one of these.

## States

- `view`: default / advanced / updateReady / updateUnsynced / updateCurrent / updateChecking / updateDownloading / updateFailed / notificationsOff / attention / degraded / removeConfirm / neverAsks / commandTaken / commandMissing

General (`GeneralSettingsPage.tsx`) holds this computer, notifications and the version. `Advanced` opens in place: automatic downloads, the local core, and Remove Sigo, which macOS confirms.
The version row (`UpdateStatusRow.tsx`) always says what the updater is doing: this is the newest version, checking, downloading with its percentage, ready to restart, or what failed and how to try again.
The `sigo` command has a row below it only while it is not installed: what is in the way, and `Try again` (ADR-0126).

## Props mapping

| Board prop | Component prop                         | Notes                                                                        |
| ---------- | -------------------------------------- | ---------------------------------------------------------------------------- |
| `view`     | `computerSnapshot` / `updaterSnapshot` | Reflects default, degraded, every update state, attention, and removeConfirm |

## Tokens

- `surface-pane`, `line`, `fill-faint`, `fill-hover`, `fill-selected`, `fill-switch-on`, `fill-switch-off`, `accent`, `fg`, `fg-muted`, `fg-subtle`, `radius-card`, `radius-row`, `radius-inner`, `radius-capsule`, `text-body`, `text-label`.

## Accessibility

- System close controls and Command-W close the focused Settings window. Closing retains the selected section.
- All switches, menus, and buttons expose explicit `role`, `accessibilityLabel`, `accessibilityState`, and keyboard activation.

## Do not

- Do not add a Save button; all settings apply immediately (`Decision 0039`).
- Do not open a dialog for something a row or a page can do. Dialogs are for confirming, and for a secret shown once (Decision 0167).
- Do not create, load, or move `sigo.webview` when opening or closing Settings (`Decision 0158`).
