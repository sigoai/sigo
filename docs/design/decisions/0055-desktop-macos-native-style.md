---
id: 0055
title: Desktop aligned with the native macOS style
group: Visual (decided 2026-12-03)
date: 2026-12
---

# 0055 Desktop aligned with the native macOS style

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): Spaces use a folder icon instead of a letter tile, in the sidebar, the Command palette and New terminal.

> 2026-12-03, finalized by the owner: the design follows the Apple style. During implementation, the existing component library is reworked, the sidebar uses native vibrancy, and glisse is not introduced.

## Background

[0018](./0018-platform-visual-style.md) decided that the desktop / Web shell "follows a restrained Linear-style look". After the Bots boards were drawn, the owner wanted the desktop changed to the Apple style, referencing macOS's App Store and System Settings, as well as the Bot interface in the Grok desktop app.

We also evaluated replacing the component library directly with [glisse](https://github.com/0kzh/glisse) (a React liquid-glass component library, MIT) and ran a pilot in Electron (branch `claude/quizzical-galileo-15c21e`, commit `13fce4b1`, report `glisse-pilot-report.md`, not merged). The conclusion is in "Rationale".

## Decision

The desktop / Web shell changes to match the look of native macOS apps. The brand accent color ([0017](./0017-brand-accent-indigo.md)), the status colors ([0008](./0008-agent-status-colors.md)), and the icon rules ([0019](./0019-icons-inline-svg-no-emoji.md)) stay unchanged.

- **Sidebar** (superseded by [0058](./0058-sidebar-flat-rail.md)): a flat, full-height rail flush with the window edges, on the ground color, with no material. The top holds the traffic lights, the collapse button, and the new button, with a rounded search box (⌘K) below.
- **Groups**: group titles are small gray bold text (12 / 600), and the always-visible collapse arrow is removed (it appears on hover). Groups are separated by whitespace, not horizontal rules.
- **Rows**:
  - Bot rows change to two lines (name + last sentence), with a 32px avatar and a row height of about 50, consistent with Messages and Grok's conversation list.
  - Space rows are 34 high, with a 22px rounded-square letter icon in front, like an app icon.
  - The selected state is a light gray background with radius 10, not an accent-colored background.
  - The waiting-on-you count becomes a solid amber capsule.
- **Account**: a row at the bottom of the sidebar, with the avatar, name, and settings gear.
- **Main area**: no more bordered cards; content spreads directly on the canvas. Toolbar buttons float over the content: a name capsule in the middle, round icon buttons on the right, all using a floating surface with a thin outline. Body text is at most 680 wide, font size 15, line height 23.
- **Controls**:
  - Buttons, segmented controls, and input boxes all become capsule-shaped (fully rounded).
  - A segmented control becomes a white sliding thumb inside a light-background capsule.
  - The message input becomes a floating large capsule: a "+" on the left, a microphone on the right, and then a solid round send button.
- **Right home panel**: the same floating rounded panel as the sidebar. Lists become inset grouped (group background with radius 12 and thin lines between rows), as in System Settings.
- **Font**: UI text uses the system font (SF Pro / PingFang), falling back to Inter. Code and the terminal still use JetBrains Mono.
- **Materials**:
  - The macOS desktop sidebar uses Electron's native vibrancy (`vibrancy: "sidebar"` on `BrowserWindow`, that is, NSVisualEffectView). In the web page, the sidebar background is transparent so the system material shows through. Native vibrancy blurs the desktop behind the window, not the page content.
  - Web and Windows fall back to CSS `backdrop-filter` with `surface-vibrancy`; where that is not supported, an opaque background is used.
  - Other overlays (the right home panel, popup menus) use CSS blur or an opaque background. The main area and terminal cards stay opaque ([0021](./0021-pane-card-shell.md)).
  - The refraction effect of liquid glass is not used. (Superseded for small floating Desktop surfaces by [0261](./0261-small-floating-surfaces-are-glass.md).)
- **Component library**: glisse is not introduced. Capsule buttons, white-thumb segmented controls, and capsule input boxes are all changed on the existing components in `apps/web/src/ui`, going through `design-system`. Tokens are added in `packages/design-tokens`.

Boards: [`DeskShell`](../DeskShell.dc.html) (sidebar, top bar, capsule tabs) and [`PaneCard`](../PaneCard.dc.html) (terminal card). The initial trial board, DeskShellMac (which included the Bot main area with `view=bot` and the home panel), was merged into DeskShell and then deleted. The original is in commit `ce74a748`. The Bot main area and home panel are redrawn in this style in [`DeskBotChat`](../DeskBotChat.dc.html). Terminal cards follow the same style: radius 14, a capsule segmented control "Terminal / Chat" in the title bar, the terminal area flush to the card edges and separated from the title bar by a single hairline only (2026-12-03 revision; originally an embedded rounded terminal background of radius 10 inset 6 on all sides). Cards in Needs you state still use the amber outline ([0024](./0024-pane-needs-attention-ring.md)).

### Tokens needed

The local variables in the samples are all built from existing tokens, with no hard-coded color values. When changing the component library, add the following to `packages/design-tokens`:

| Name                    | Purpose                                                        | Used in sample for now                      | Implementation                                                                                   |
| ----------------------- | -------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `surface-vibrancy`      | Translucent material for the sidebar and right panel           | `surface-sidebar` tuned to 78% opacity      | New token                                                                                        |
| `fill-sidebar-selected` | Sidebar selected-row background                                | `fill-selected`                             | Reuse, no new token                                                                              |
| `fill-pill`             | Search box, capsule buttons, message bubbles, group background | `fill-regular`                              | Reuse, no new token                                                                              |
| `elevation-sidebar`     | Floating panel's thin outline and soft shadow                  | `line-hair` thin outline + `elevation-lift` | New token                                                                                        |
| Radius tiers            | Panel 16, row 10, group 12, controls fully rounded             | Sample writes values directly               | Add tiers; later consolidated into concentric tiers by [0056](./0056-concentric-radius-scale.md) |

Also: the system font stack (SF Pro / PingFang, falling back to Inter) goes into the font tokens. The traffic lights are still gray dots in the sample; in the real window they are drawn by the system.

## Rationale

- The references the owner uses (App Store, System Settings, Grok Bot) all follow this style: a floating translucent sidebar, two-line lists, capsule controls, and inset grouped lists. (Sidebar Bot rows and Inbox rows were later changed back to single lines; see the revision below.) Bots center on conversation, so this is a better fit than Linear's dense tool look.
- The Apple look mostly comes from layout, corner radii, materials, and typography, not from liquid-glass refraction. It can be achieved with our own tokens and components.
- Reasons for not introducing glisse (measured in the pilot on an M2 Pro, 120 Hz, Electron 45):
  - Under default settings, small controls refract constantly. During continuous terminal output, the frame rate dropped from 120 to about 80, and GPU usage rose from about 30% to about 77%.
  - Behind our glass is mostly solid color, so refraction is barely visible and the benefit is small.
  - Its edge light and displacement map are `data:` images. Using it would require adding `img-src 'self' data:` to the desktop CSP.
  - It has only 28 components, while our component library has over sixty (radix-ui + Tailwind). Introducing it would mean two coexisting systems, and components such as `Sidebar` would overlap with the existing sidebar and shortcut logic.
- Reason for using native vibrancy on the sidebar: in the pilot, even with only CSS blur enabled, GPU usage doubled during terminal output (from about 30% to about 64%). Native materials are composited by the system and do not repaint with page content.

## Superseded old decisions

This replaces the sentence in [0018](./0018-platform-visual-style.md) saying the desktop / Web "follows a restrained Linear-style look". The iOS and Android parts are unchanged. The geometry and focus rules of the pane card decisions (0021–0027) are kept, and their radii and outlines are rechecked against the new tiers.

## Corresponding check rules

Pending check: none yet; relies on design review. First change the tokens and component library (going through `design-system`), then rework the desktop boards block by block. Gallery baselines are updated along the way.

## Revision

- 2026-12-03: terminal cards drop the embedded terminal background. A rounded box inside a card is a double container, and its 6px all-around inset also eats terminal rows and columns. Now the terminal area is flush to the card edges, with a `line-hair` divider under the title bar, and text padding kept inside the terminal (10 × 12). Anomaly bars, transfer bars, and exit bars keep 6px all around, with a hairline above the reply-needed footer. The actual app was already flush to the edges, so no deviation is needed.
- 2026-12-03: the card title bar is reduced from 40 to 32 (the pane menu button is 24). This lands on the 8px grid and gives the height to the terminal. The implementation is synced to 32.
- 2026-12-03: the workbench top bar is streamlined. (1) The top bar no longer shows the Space name, since the sidebar highlight already marks the current Space. When the sidebar is collapsed, the top bar's leftmost items are, in order, the traffic lights (desktop), the expand-sidebar button, and the Space tile icon and name (DeskShell `sidebarCollapsed`). (2) Tabs are left-aligned, with "+" right after the last tab, and the right side is left empty for future global actions, consistent with iTerm, Ghostty, and Terminal.app. (3) The light-background capsule is removed from the tab bar. Unselected tabs have no background and use the secondary color with regular weight. The selected tab is a floating white thumb with a `line-hair` thin outline, in the primary color and bold, which increases the contrast between selected and unselected. (4) "Being viewed" moves from the top bar to after the online count in the bottom bar, as background information only. When another device actually types, the pane title bar's `note` (such as "iPhone just typed") and the typed-into hint bar remind the user. Implementation is in the SIGO-316 deviation.
- 2026-12-03: sidebar Bot rows and Inbox rows change back to single lines. The sidebar height is tight, and two-line lists fit only half as many items at the same height. The subtitle content has other homes: a Bot's last sentence is in the session, and an Inbox question is in the reply-needed bar at the bottom of the pane. Hover tooltips and screen-reader labels cover the rest. The rules are in the [0051](./0051-bot-home-and-sidebar.md) revision, and the implementation is in the SIGO-316 deviation.
- 2026-12-03: corner radii are consolidated into concentric tiers per [0056](./0056-concentric-radius-scale.md) (panel 16 / card 12 / row 10 / inner 6 / bubble 24 / tile / capsule). Terminal cards change from 14 to 16, on the same level as the sidebar. Dialogs are unified at 16, and content cards inside surfaces are unified at 12. The 14 and container-10 values written above are superseded by 0056.
