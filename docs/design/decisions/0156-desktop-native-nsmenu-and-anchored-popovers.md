---
id: 0156
title: "Desktop action menus use native NSMenu, while rich Chat selectors stay anchored Popovers"
group: Workbench (decided 2026-12-20)
date: 2026-12-20
---

# 0156 Desktop action menus use native NSMenu, while rich Chat selectors stay anchored Popovers

> 2026-12-20. Applies to the native macOS Desktop workbench ([ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md), `SIGO-1101` / `SIGO-1114`). Extends [Decision 0114](./0114-chat-agent-settings-and-text-size.md) and [Decision 0144](./0144-pane-name-and-terminal-id.md).

## Background

The Electron workbench rendered right-click context menus and toolbar action dropdowns as custom HTML popovers. On native macOS (NSH), rendering pure action menus as custom TSX views inside the window loses native AppKit menu tracking, type-ahead, submenu delay, keyboard navigation, and system panel layering above `sigo.pane` and `sigo.webview`. Conversely, rich selectors that carry multi-line descriptions and footnotes (such as Chat's Model, Effort, and Permissions pickers) cannot fit `NSMenu`'s single-line item layout without losing clarity.

## Decision

### 1. Native `NSMenu` for Desktop action and context menus

- All Desktop right-click context menus (Tab, Space, Inbox row, Pane title bar, Files row) and pure-action dropdown menus (TabBar `+` Create, Pane `...`, Computer filter, Sidebar section menus, TerminalPeek `...`) render as native macOS `NSMenu` via NSH's `Menu.popup`.
- Menus float in native AppKit menu panels above `sigo.pane` and `sigo.webview` without shifting or resizing the underlying terminal layout.
- Items may use SVG template icons, SF Symbols, keyboard shortcuts, checkmarks, submenus, and disabled states (`Not installed` agents in the Create menu).
- Because NSH on macOS ignores `destructive` styling on `NSMenu` items, destructive actions (such as `End terminal`) are separated by a divider, named unambiguously, and confirmed with a native `NSAlert` (`AlertDialog.show`) when destructive.
- Application menu bar updates (`Menu.setApplicationMenu`) diff menu structure snapshots before syncing so high-frequency title changes do not rebuild the menu bar.

### 2. Anchored `Popover` for Chat selectors and rich overlays

- Chat's **Model**, **Effort**, and **Permissions** selectors ([Decision 0114](./0114-chat-agent-settings-and-text-size.md)) carry multi-line descriptions, section headers, and session-scope notes; they open as anchored `Popover` overlays (`nsh/base` `Popover`), not `NSMenu`.
- Overlays that host search inputs or forms (Command palette and its Actions panel, `DeskNewTerminal`, Worktree picker, and Settings) remain `Dialog` or `Popover` overlays.

### 3. Boards

- `DeskShell` (TabBar Create menu, Inbox row menu), `PaneCard` (Pane menu), `TerminalPeek` (More actions menu), and `DeskFiles` (File row context menu) align their Desktop menu surfaces with native macOS `NSMenu` geometry (`surface-float`, `elevation-modal`, `line-hair` outline, `fg` text, hairline separators), matching `DeskComputerTray`.
- `ChatAgentSettings` keeps its anchored `Popover` layout for Model, Effort, and Permissions.

## Rationale

Using `NSMenu` for every pure action menu makes Sigo feel like a first-class macOS application, guarantees zero airspace conflict over Metal panes and `WKWebView`, and eliminates bespoke menu positioning bugs. Keeping rich multi-line selectors in anchored `Popover`s preserves the readability established in Decision 0114.

## Superseded old decisions

None. Amends Desktop menu presentation on `DeskShell`, `PaneCard`, `TerminalPeek`, and `DeskFiles`; Web surfaces keep their existing popover menus.

## Corresponding check rules

- `pnpm design:check` validates updated board specs (`DeskShell`, `PaneCard`, `TerminalPeek`, `DeskFiles`, `ChatAgentSettings`).
- Desktop automation tests (`sigo.automation.v1`) assert native menu models and item selection by ID rather than clicking inline menu DOM nodes.
