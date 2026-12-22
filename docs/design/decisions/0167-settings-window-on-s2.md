---
id: 0167
title: "Settings on S2 in one macOS window: 880 wide, icons in the sidebar, This computer and Updates back in General, and new Terminal and Notifications pages"
group: Settings (decided 2026-12-22)
date: 2026-12-22
---

# 0167 Settings on S2 in one macOS window: 880 wide, icons in the sidebar, This computer and Updates back in General, and new Terminal and Notifications pages

> 2026-12-22. The owner chose S2 as the base and confirmed the boards on the same day; code follows them. Joins [0160](./0160-macos-settings-window.md) (an independent macOS window) with [0164](./0164-settings-open-list-and-plain-copy.md) and [0165](./0165-settings-rows-say-one-thing.md) (the S2 open list and its copy).

## Background

Two lines of work merged on 2026-12-20. One moved Settings into its own macOS window. The other redrew every page as the S2 open list. The merge kept the window's older boards for General, the sidebar and startup recovery, so those three lost S2, while the other pages kept S2 inside a dialog that macOS no longer has. The app was then built from the older boards. Terminal had a section but no page board, and nothing let people choose what may notify them on the computer.

## Decision

### Window

- **880 wide, at least 620 tall.** This replaces 740 by 570: S2 rows need about 600px, and 532px wrapped second lines and token rows. Width is fixed. People can drag the height, and the window keeps it. It is still limited by the display work area.
- **One surface.** Sidebar (208px) and content share `surface-pane` with a 0.5px `line-hair` line between them. The sidebar has no background of its own.
- **A 52px top row.** The window controls sit in the sidebar, the page title (20/26 600) in the content, on one line. Sections start 12px below. Opening, focus, dragging, Command-W, and disabled Minimize and Zoom stay as in 0160.
- **Confirmations cover this window only.** The scrim stays inside Settings; the workbench stays usable.
- **Web keeps its dialog** (0039, 0164) with the same inside: the `Settings` label takes the place of the window controls, and the close button sits at the right of the title.
- **Boards draw the window as tall as the page**, so everything shows. A page that fits is drawn at 620.

### Sidebar

- Each row has a 16px outline icon, 8px before the label: `fg-subtle`, and `fg` on the selected row. The icons are the ones `settings-sections.ts` already names, plus `bell`.
- Two groups, set apart by 12px and no heading. What the app does: General, Appearance, Terminal, Shortcuts, Notifications. What the account holds: Plan and usage, Models, Personal access tokens. The account card stays on top.
- Web shows Appearance, Shortcuts and the account group.
- The notice dot from [0152](./0152-this-computer-explains-itself.md) goes back to General.

### Pages

- **General** holds This computer, Updates and Advanced, as in 0164. This computer and Updates are no longer sections of their own: each was two or three rows. A link or command that names either one opens General.
- **Appearance** holds everything judged by eye: Theme, Terminal colors, Density. Preview cards are drawn from the real themes. Each preview wears its own theme's tokens, and "Follow system" and "Follow theme" show both halves.
- **Terminal** (new, macOS only) holds Text (Font, Font size) and Input (Copy on select, Left and Right Option key, Secure Keyboard Entry). Font and size leave Appearance; Copy on select and the Option keys leave Shortcuts. Web has no Terminal page, so it keeps them where they were.
- **Shortcuts** on macOS is only about shortcuts. Restore defaults there no longer resets Copy on select or the Option keys.
- **Notifications** (new, macOS only):
  - Agents: **Needs you** (which includes Error, as in Inbox) and **Done**, each a switch. Never for the terminal being looked at, or one muted in Inbox ([ADR-0007](../../adr/0007-agent-status-inbox.md)).
  - Style: **Play a sound**, and **Count on the Dock icon**, the number of agents that need you.
  - When macOS has not been asked or said no, the page starts with that and the one step that fixes it. The switches that depend on it keep their value and are disabled. The Dock count needs no permission and stays on.
- **Add provider** gets the S2 pass it missed. On macOS it is a page under Models with a back button, since nothing stacks on Settings (0158). On Web it stays a 520px dialog.
- **Startup recovery** keeps 0160's place in the main window and takes the S2 surface, buttons and words.

## Rationale

One window with one look is easier to learn than three. Icons let people find a section by shape, which matters more now that the list mixes app and account pages. Terminal settings were on three pages; people look for them under Terminal. Theme cards that were three gray boxes said nothing about the themes. The Notifications page is the one thing Sigo asks of people all day without a way to tune it on the computer.

## Not covered

Notification sounds to choose from, volume, position, quiet hours, a sidebar search field, and per-computer notification rules. Mobile settings are unchanged.

## Superseded old decisions

- [0160](./0160-macos-settings-window.md): the 740 by 570 size, the section list and order, and "Sigo's grouped settings controls".
- [0158](./0158-desktop-native-settings-sections.md): This computer and Updates as sections, the notice dot on This computer, and the section order.
- [0143](./0143-settings-forms-clarity.md): "No Notifications item". Notifications has a page now. Labs still has none.
- [0164](./0164-settings-open-list-and-plain-copy.md) and [0165](./0165-settings-rows-say-one-thing.md): where font, size, Copy on select and the Option keys live on macOS. Their row, button and copy rules stay.

## Corresponding check rules

- `pnpm design:render` for every Settings board shows the same frame, sidebar and form kit in light and dark.
- When code follows, check on macOS that the width is fixed, the height is kept, links to This computer and Updates open General, and the Notifications page matches the system permission in all three states.
- The Settings page list in [ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md) section 5 changes with the code.
