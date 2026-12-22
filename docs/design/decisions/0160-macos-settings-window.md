---
id: 0160
title: macOS Settings opens in its own window
group: Settings
date: 2026-12-20
---

# 0160 macOS Settings opens in its own window

> Window size, section list and controls revised by [Decision 0167](./0167-settings-window-on-s2.md). Opening, focus, closing and startup recovery stay.

## Background

The Desktop Settings dialog was sized for the longest page and dimmed the workbench. Short pages such as General left much of the dialog empty. A separate window lets people move Settings aside and see changes to the workbench as they make them.

## Decision

### Opening and closing

- The macOS app has one independent, nonmodal Settings window. The app menu, Command-Comma, and the workbench Settings button open it or bring it to the front. People can move it aside and interact with the workbench while it remains open.
- Center each new Settings window over the visible workbench and fit it within that display's work area. When the workbench is unavailable, center Settings in the primary display's work area. Bringing an open Settings window forward preserves its position.
- When opened without a section, the window shows the last selected section, or General on first open. An entry point that names a section selects it in the same window, including a computer notice that opens This computer.
- Place the native macOS window controls at the top of the sidebar, aligned with the active section heading in the content column. Both header areas support window dragging. Command-W closes Settings when it has focus. Minimize and zoom are disabled.

### Layout and content

- Put the existing app-level sections in a stable sidebar. General, Shortcuts, Terminal, This computer, Updates, Appearance, Account, Plan and usage, Models, and other available app-level sections all use the same window. Use Sigo's grouped settings controls and theme.
- Keep the window at 740 by 570 points across sections, limited by the display work area. The 208-point sidebar and the content pane scroll independently when needed. Keep the window controls and active section heading in view.
- Changes apply immediately. Theme and terminal typography changes appear in the workbench while Settings is open.

### Startup recovery

- When a local Core startup failure or an actionable version mismatch blocks the Workbench, show the recovery view directly in the main area when the Workbench is selected. Reuse the This computer status and actions from [0152](./0152-this-computer-explains-itself.md), including retry or update when applicable.
- Settings and accessible Web surfaces remain available. A local Core failure leaves the current Web surface in place so the user can keep working. When Core recovers, a selected Workbench resumes in place. Any selected Web surface stays in the foreground. See [ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md#5-web-surfaces).

## Rationale

One window gives Settings a consistent location across entry points. A stable frame keeps the controls in place when switching sections, and the native window controls preserve independent focus and close behavior. The recovery view gives people a next action where they expected to see the workbench. See [Apple's Settings guidelines](https://developer.apple.com/design/human-interface-guidelines/settings) and [SettingsLink](https://developer.apple.com/documentation/swiftui/settingslink).

## Superseded old decisions

- [0039](./0039-settings-dialog.md) describes the browser Settings dialog. This decision governs app-level Settings on macOS.
- [0152](./0152-this-computer-explains-itself.md) supplies the status and recovery actions. Its startup presentation is now the main window's recovery view.
- [0158](./0158-desktop-native-settings-sections.md) supplies the native implementation and section scope. This decision supersedes its modal presentation and sets the sidebar order in the independent window.

## Corresponding check rules

- Update the Desktop boards for General, Shortcuts, and blocked startup. Use General and Shortcuts to settle the shared width and check short and scrolling content in light and dark appearances.
- On macOS, verify that Settings opens centered over an off-center workbench, recenters on reopen, and keeps its position when brought forward. Verify that section links select their target, Command-W closes the focused Settings window, and the workbench remains interactive. Confirm live appearance changes with both windows visible and recovery from a blocked startup.
