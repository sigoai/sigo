---
id: 0058
title: Desktop sidebar is a flat full-height rail, not a floating card
group: Visual (decided 2026-12-04)
date: 2026-12
---

# 0058 Desktop sidebar is a flat full-height rail

> **Revised 2026-12-06 by [0069](./0069-workspaces-entry-in-sidebar-footer.md).** The sidebar body holds only personal sections (Bots, Spaces, Inbox); Workspaces open from a footer icon.

> 2026-12-04, decided by the owner: the sidebar is not a floating card. It sits flush with the window edges, like Linear, and does not use native vibrancy.

## Background

[0055](./0055-desktop-macos-native-style.md) (2026-12-03) described the sidebar as a rounded panel floating inside the window (radius 16, inset 8 on all sides), with a semi-transparent native vibrancy material. The Apple-style boards ([DeskShell](../DeskShell.dc.html)) were drawn that way.

On 2026-12-04 the owner asked whether the sidebar should be a card at all, noting that Linear and similar tools do not use card-style sidebars. Reasons against the floating card:

- It takes horizontal project from a narrow column, and the inset edges and corners add visual weight with no information.
- With the pane cards in the main area, the shell would contain two competing cards. The eye can no longer tell navigation from content.
- The sidebar holds dense nested lists (Bots, Spaces with worktree children, Inbox groups, computer groups). A full-height rail gives them one continuous track and no nested container.
- The traffic lights sit inside the card, which does not match the system title-bar convention.

The existing implementation already follows the flat direction: [0021](./0021-pane-card-shell.md) puts the shell on the ground color with no divider lines, and [`styles.css`](../../../apps/web/src/styles.css) has no sidebar background, border, or radius. Native vibrancy was never added to the code.

## Decision

The sidebar is a flat, full-height rail.

- **Geometry**: the sidebar touches the top, bottom, and left window edges. It has no inset, no outer radius, and no shadow.
- **Surface**: it sits on the `ground` background, the same as the main area. No separate sidebar fill and no native vibrancy material.
- **Separation**: [0021](./0021-pane-card-shell.md) still applies, so no divider line is drawn. The separation between the sidebar and the main area comes from the pane cards in the main area.
- **Inside the rail**: the top row holds the traffic lights (desktop), the collapse button, and the search button, matching the tab bar height. Group titles, rows, and selection follow [0055](./0055-desktop-macos-native-style.md) and [0056](./0056-concentric-radius-scale.md): the selected row is a light-gray `row` tier background, and the rail itself has no radius.
- **Account row**: stays at the bottom of the rail, as in [0055](./0055-desktop-macos-native-style.md).
- **Vertical scrollbars** follow the shared [sidebar scrollbar alignment](./0133-unified-flat-right-rail-and-bot-home.md#sidebar-scrollbar-alignment).

## Rationale

- A full-height rail matches the density of a tool used all day, and reserves the card language for the work surfaces (panes), where it carries meaning ([0021](./0021-pane-card-shell.md)).
- Linear, Raycast, and the native macOS sidebar in its classic layout are all full-height and flush with the edge. Users of those tools already read this shape as navigation.
- Dropping the vibrancy material removes a compositing cost during terminal output (see [0055](./0055-desktop-macos-native-style.md) Rationale) and keeps the terminal text contrast fixed.
- The floating panel gained little in the Bots flat-list direction ([0051](./0051-bot-home-and-sidebar.md)), where the sidebar is a flat list anyway.

## Superseded old decisions

Superseded in [0055](./0055-desktop-macos-native-style.md):

- The **Sidebar** bullet: the floating rounded panel (radius 16, inset 8) and the sidebar's "semi-transparent material" are replaced by the flat rail above.
- The **Materials** bullet, for the sidebar only: the macOS native vibrancy (`vibrancy: "sidebar"`) and the Web `surface-vibrancy` fallback are not used for the sidebar. Right home panel and popup menus keep their own rules.
- The `surface-vibrancy` and `elevation-sidebar` tokens in the "Tokens needed" table are not added for the sidebar.

Everything else in [0055](./0055-desktop-macos-native-style.md) is unchanged, including the main-area cards, the right home panel, and the controls.

## Corresponding check rules

- Relies on design review. No automated check yet for the sidebar having no radius or shadow.
- [0021](./0021-pane-card-shell.md) check: the deprecated-token baseline (`docs/design/deprecated-token-references.baseline.json`) must not grow.

## Follow-up

Done: [DeskShell](../DeskShell.dc.html) draws the flat rail, and the code sidebar matches it. The remaining DeskShell manifest deviations cover the 0055 toolbar and control styling, not the rail.
