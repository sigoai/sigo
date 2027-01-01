---
id: 0167
title: "Settings is one small window: four pages and your account, plain rows on one surface, and rare things out of sight"
group: Settings (decided 2026-12-22)
date: 2026-12-22
---

# 0167 Settings is one small window: four pages and your account, plain rows on one surface, and rare things out of sight

> Partly superseded by [0180](./0180-settings-lines-between-rows.md) (2026-12-23): a hairline is back between the rows of a group and beside the pages, and rows are 40px. The rest stays.

> Amended by [0268](./0268-a-device-that-waits-stands-in-the-middle.md) (2027-01-01): Devices is a page of its own in the menu, not a page inside Account.

> Partly superseded by [0210](./0210-settings-leaves-the-main-window-sharp.md) (2026-12-26): on macOS the main window is no longer out of focus behind Settings. Web keeps it.

> 2026-12-22. Revised the same day. The first version put S2 in an 880-wide window with nine sections; the owner found it heavy and asked for the ease of Claude's own app and Grok's. The owner approved the lighter version from a clickable page, and these boards follow it. The owner confirmed the boards the same day; code follows them. It goes with [0168](./0168-main-window-one-tree-one-sheet.md), which does the same for the main window.

## Background

Settings had grown to nine sections, and every row carried a line, a border or a sentence. It read as a control panel. Most visits are for one switch. The S2 rows were clear one at a time and tiring together.

## Decision

### Window

- **760 by 560.** This replaces 740 by 570 and the 880 of the first version. Width is fixed; people can drag it taller, and the window keeps the height. Opening, focus, dragging, Command-W and the disabled Minimize and Zoom stay as in 0160.
- **One surface.** Sidebar (172px) and page share `surface-pane`, with no line between them. The 52px top row holds the window controls and the page title (17/22 600) on one line.
- **While Settings is in front, the main window is out of focus**: an 8px blur and `fill-scrim` at 40% over all of it, except the system window controls. The window stays independent (0160): clicking the main window brings it forward and clears the blur, and Settings stays open. Other apps and the desktop are not touched. With Reduce transparency on, it only dims. Appearance has its own previews, so a change can be judged without the main window.
- **Web is the same thing as a dialog** over the same blur: `Settings` takes the place of the window controls, and a close button sits at the right. Web has no General page.
- Questions that ask before something cannot be undone cover this window only.
- Boards draw the window as tall as the page, so everything shows.

### Pages

- **General, Appearance, Keyboard, Models**, and at the bottom of the sidebar **your name**, which opens **Account**. Plan, Devices and Personal access tokens are pages inside Account with a back button; Account stays selected.
- **General**: Available to your other devices, Start at login; Notify me when an agent Needs you or Finishes; the version and Check for updates; Advanced, closed, with automatic downloads, the local core and Remove Sigo.
- **Appearance**: the theme as three pictures; one terminal preview that answers Colors, Font and Size as they change; Compact sidebar.
- **Keyboard**: how keys behave in a terminal, then every shortcut. Test, export, import and restore are behind the dots.
- **Models**: providers by the computer that holds the key, and the Bots that use each. Add provider is a page under Models; on Web it is a 520px dialog, because Bots open it too.
- **There is no Terminal and no Notifications page.** Their rows are where people look for them: text under Appearance, keys under Keyboard, notifications under General. Links and commands that name an old section open the page that holds it now.

### Rows

- A row is at least 38px: 13/18 text, no line above it and no box around it. Groups are 26px apart; a group has a 12/16 `fg-subtle` label only when the rows need one.
- **The value is at the right, in `fg-subtle`.** A chevron means a page, up-and-down arrows mean a menu, a switch means on or off. Buttons are plain words (26px, a hover fill). `accent` marks the one step that fixes something. A filled button appears only when a page asks for one thing.
- **A second line only says what the first cannot.** Normal is not said: a device that is online has no word.
- **Rare things are out of sight**: behind Advanced, or behind the dots of the row they belong to. The start of a token, its dates and Revoke are there. So are Delete account (the dots of Account) and linking a computer without a browser by its code (the dots of Devices).
- **When something is wrong, the page says so first**: one tinted block, one sentence, one button. Nothing is tinted while all is well. A provider that stops working says why and who it stops, on its own row.

### Changing a shortcut

It happens on the row: press the new keys, then Save. A clash is one sentence, and the button says what it does (Use anyway, Pass to terminal), so there is nothing to tick. Key position, where the shortcut works, a second key, and no key at all wait behind Options.

### Notifications

Two switches: Needs you (which includes an error) and Finishes. Never for the terminal being looked at, or a muted one ([ADR-0007](../../adr/0007-agent-status-inbox.md)). Turning one on asks macOS the first time. If macOS said no, one row says so and opens System Settings, in place of switches that would do nothing.

### Startup recovery

It keeps 0160's place in the main window: the ground and raised card of 0168, one sentence, one button. Add phone is a page under Devices, one picture and one sentence at a time. The sidebar's Add phone opens the same page.

## Rationale

People open Settings to change one thing and leave. Four short pages can be taken in at a glance, so there is less to search and nothing to learn. A quiet page also makes the tinted block mean something when it appears. The account is not a kind of setting, so it sits where your name is.

## Not covered

A sound choice, the Dock count, volume, quiet hours, per-computer notification rules, and a search field for Settings. Mobile settings are unchanged.

## Superseded old decisions

- [0160](./0160-macos-settings-window.md): the size, the section list, and "Sigo's grouped settings controls". The independent window stays.
- [0164](./0164-settings-open-list-and-plain-copy.md) and [0165](./0165-settings-rows-say-one-thing.md): 14/20 headings, 52px rows with a line above each, boxed buttons, and segmented controls. Their rule that copy describes the computer and never its internals stays.
- [0143](./0143-settings-forms-clarity.md): the section and group pattern. Changes still apply at once, and destructive actions still confirm.
- [0158](./0158-desktop-native-settings-sections.md): the section list, order, and where the notice dot sits (General).
- [0069](./0069-workspaces-entry-in-sidebar-footer.md) and [0080](./0080-no-welcome-sign-in-in-settings.md): the account card at the top of Settings with a plan tag. Account is at the bottom, and it is still the only place to sign in.
- [0161](./0161-add-phone.md): the Add phone dialog over the workbench, and its second column of steps. The rest stays.
- [0100](./0100-personal-access-tokens-settings-section.md): tokens as a section of their own. The dialogs and their rules stay.

## Corresponding check rules

- `pnpm design:render` for every Settings board shows the same window, sidebar and rows in light and dark.
- When code follows, check on macOS that the width is fixed and the height is kept, that old section links open the right page, and that notifications match the system permission.
- The Settings page list in [ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md) section 5 changes with the code.
