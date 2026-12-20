---
board: DeskShell
component: apps/web/src/features/workbench/desk-shell.tsx#DeskShell
---

# DeskShell

Full-window shell for the Desktop / Web workbench: sidebar (Inbox / Spaces), tab bar, and pane grid. Board [DeskShell](../../../../../docs/design/DeskShell.dc.html), reused by `MainCards`, `MainChat`, `DeskStatePanes`, `DeskPalette`, `DeskNewTerminal`, `DeskAddPhone`, and `DeskStateCoreLost`; design decisions [0010](../../../../../docs/design/decisions/0010-sidebar-inbox-spaces.md), [0149](../../../../../docs/design/decisions/0149-calmer-even-workbench-sidebar.md), [0021](../../../../../docs/design/decisions/0021-pane-card-shell.md), [0022](../../../../../docs/design/decisions/0022-pane-card-geometry.md), [0063](../../../../../docs/design/decisions/0063-remove-workbench-status-bar.md), and [0138](../../../../../docs/design/decisions/0138-pane-focus-by-background-only.md). In code, `DeskShell` (`desk-shell.tsx`) owns the outer grid, sidebar collapse, and main-area dimming; `WorkbenchSidebar` renders the sidebar, and `WorkbenchArea` or the standalone terminal page supplies the tab bar (with `WorkbenchTabStatus` trailing indicators) and pane area.

## Structure

- Root: full-window grid on `surface-ground`; the main area has no outer border and places the tab bar and pane grid directly on the canvas (decisions 0055 / 0058 / 0063). Without a sidebar the root acts as a transparent `contents` wrapper.
- Sidebar: flat full-height rail (264px wide, flush with window edges, on `surface-ground`, decision 0058) with no divider line. The 44px top row holds the new-terminal (`+`) action above a full-width 32px Search field with `radius-row` corners (`⌘K`). A persistent 32px square sidebar toggle sits on the same title line. In a macOS window it sits beside the native traffic lights. In macOS full screen its icon aligns with the Search magnifier. The toggle holds its position and keyboard focus when the sidebar expands or collapses. Type and rhythm follow decisions 0149 and 0157: rows are 13px at height 30 and nested rows 26, weight 400, and 500 when the row needs you or is unread; the section headers (Bots, Spaces, Inbox) are 12 / 600 `fg-muted` at height 24, 20px apart, without persistent disclosure chevrons; Inbox group labels and all metadata (branch, times, counts, the Space or Bot before an Inbox title, `⌘K`) are 11px. A Bot's count is a red `status-attention` number (11 / 600), not a filled badge. The Spaces header carries a computer filter icon button (`Filter by computer`, tooltip `All computers`), and a computer row's `+` (New Space) shows only on hover and keyboard focus. Metadata is `fg-subtle` and steps up to `fg-muted` on a selected row. Section header text starts 18px from the sidebar edge; row marks sit in an 18px slot at 18px so row text starts at 44px; a computer is a 30px parent row (outline computer glyph in that slot, name 13 / 500 `fg` at 44px, a 10px disclosure chevron at the end that collapses its Spaces, decision 0157); its Space rows indent 12px (mark at 30px, text at 56px) and their worktree rows follow (text at 78px); nested marks elsewhere start at 44px and their text at 66px. Spaces sits on top (capped at 45%) and Inbox fills the remaining height below. A computer row has no online dot; an offline computer says so before its chevron (`Offline 12 min`, 11px `fg-subtle`). Space and computer names truncate with an ellipsis, the branch label gives way first, an empty branch label takes no gap, and the tooltip carries the full name. Space rows carry an outline folder in `fg-subtle` (the stroke of the worktree branch glyph), leave out the default branch, and put the behind-remote count in the row tooltip and the Space menu's footer instead of the row; selected rows use `radius-row` with `fill-selected`. Linked-worktree rows show one name (branch if identical to tail, otherwise name, with the other in tooltip) and an aggregated status dot. Inbox rows are single-line (leading bare 16px agent brand SVG or Bot dot-avatar on Bot task rows, the Space or Bot, title, optional pin, time, trailing Sigo status glyph that fades to `⋯` on hover/focus, decision 0062), putting the `Needs you` question in tooltip and `aria-description`; the In progress spinner keeps `status-active` in the sidebar. Nested helper rows use a leading 14px agent icon and trailing status glyph. Worktrees and helpers hang off their parent on a rounded-elbow guide in `line` (`SplitSidebarNestGuide`): the line runs under the parent's mark, each child branches in, and the last one ends in the elbow; a `Next` button (next-attention, no default chord) sits on the Inbox header right and the header count badge appears only when collapsed (decision 0051). Bottom borderless footer shows a 52px row with Labs entries (`Workspaces`) on the left and `Add phone` + `Settings` on the right when signed in (no account avatar, name, or plan tag; decision 0069), or a 60px row with `Add phone` + `Account` + `Settings` when signed out (decision 0080).
- Tab bar: height 44, matching the sidebar header row and centered on the desktop traffic lights (decision 0084); the Space folder and name appear on the left only when the sidebar is collapsed; `role="tablist"` of free-standing 32px tabs with no track: agent mark with a status badge, weight 500 for every tab, raised `surface-float` selected tab (`elevation-rest` plus a 0.5px `line-hair` ring; decision 0086), capsule radius, content width up to 220px shrinking to 120px before the strip scrolls, close button on the selected tab only; 32px Create button right after the last tab; right side stays empty by default and shows on-demand conditional indicators (`<Device> is observing`, `Directory syncing`, and dev-only instance badge; decision 0063).
- Create menu opens below the button. `Terminal` launches a shell in a new tab within the current Space. `New Scratch Terminal` opens the Files root's Scratch shell, with the Scratch shortcut shown next to the action. `New Space` opens a separate Space and its first shell on the current target. Use the arrow keys to navigate, Enter to choose, and Escape to return to the trigger. The Desktop new-tab shortcut launches a shell directly and is shown beside `Terminal`.
- The Create menu starts supported agents in the current Space. The target checks available agents when the menu opens. Available agents appear first in preset order. Checking and unavailable results do not block opening Terminal. Confirmed missing agents show `Not installed` and cannot be selected. The selected target and focused terminal determine the directory for both checking and launching an agent.
- Pane area: tiles [PaneCard](../../ui/pane-card.spec.md) cards with a 6px gap, 6px from the tab bar and the window edges (decision 0084) (tightened to 4px above 4 panes); a single pane renders as a focused card with symmetric 6px margin. When `dimMain` is true, the tab bar and pane grid dim to 45%, desaturate, and ignore pointer events while the sidebar stays live; `workNotice` floats as a non-blocking alert card above the pane area.

## Variants

- `platform=desktop`: draws macOS window controls; Settings entry is labeled `Settings`.
- `platform=web`: omits window controls; otherwise identical.

## States

- `focus`: claude / zsh / dev
- `claudeView`: terminal / chat / changes
- `requestMode`: options / terminal
- `platform`: desktop / web
- `fullScreen`: true / false (macOS title bar)
- `bots`: signedOut / empty / populated / localOffline / quotaExhausted
- `workspaces`: off / solo / shared
- `sidebarCollapsed`: true / false
- `tabCreateOpen`: true / false

`bots` controls the sidebar Bots section (decisions 0051 / 0054 / 0080): the section is always drawn. `signedOut` draws it empty with a `Sign in to create Bots` row and a `+` that open Account and devices, no bot task rows in Inbox, and the footer with the account button; the other four tiers are signed in, render the flat Bots section above Spaces, and add bot task rows in Inbox. The signed-in footer holds Labs entries on the left and `Add phone` plus Settings on the right; the account and plan tag live at the top of Settings (decision 0069). `focus` selects the focused demo pane; `claudeView` switches the claude card view; `requestMode` passes through to the chat request card. When `sidebarCollapsed` is true, the current Space name appears in the top bar beside the persistent sidebar toggle (decision 0055).

`workspaces` controls the footer Workspaces entry (ADR-0033, decision 0069): `off` means `Settings > Labs > Workspaces` is off and hides the entry; `solo` (default, Labs ships on) shows the entry with only the private Personal Workspace; `shared` also adds Workspace Task rows in Inbox `Needs you` (trailing `Review` / `Delegate` / `Changes`). The entry needs a signed-in account (`bots` other than `off`). `workspacesActive` highlights the entry while a Workspace Task list or Task detail is open. The sidebar body has no Workspaces section and no Reviews row.

## Motion

- On wide viewports (`>720px`), toggling `sidebarCollapsed` animates the sidebar grid column between `264px` and `0px` (`--duration-moderate` `250ms` expand, `--duration-base` `200ms` collapse, `--ease-emphasized`; ADR-0010 Addendum), synchronized with the tab bar clearance for the pinned toggle and any visible macOS traffic lights so tabs glide without crossing the controls.
- The sidebar inner track stays fixed at `264px` anchored to the moving right edge so content slides cleanly out the left window edge without wrapping; sidebar header controls fade out faster (`--duration-instant`) to clear before passing beneath macOS traffic lights.
- Initial mount in a persisted collapsed state settles immediately with no animation; `prefers-reduced-motion: reduce` collapses transition durations to `0.01ms` via `reduced-motion.css`; narrow stacked viewports (`<=720px`) toggle instantaneously.
- While the sidebar column is transitioning, `CanvasStage` keeps updating pane card bounds and canvas layout every frame while deferring foreground PTY grid resizes until `transitionend`, avoiding per-frame `SIGWINCH` bursts.
- On collapse, the sidebar becomes `inert` and `aria-hidden="true"` immediately (transferring focus to the persistent toggle if focus was inside the sidebar, without disturbing terminal focus) and gains `visibility: hidden` once settled while staying mounted for `⌘J` and live layout watchers.

## Props mapping

| Board              | Code                                 | Notes                                                                                                                     |
| ------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `focus`            | `CoreWorkbenchArea` internal state   | Focused pane is local view state rather than an external prop                                                             |
| `claudeView`       | —                                    | Chat view is not yet implemented in code (SIGO-142)                                                                       |
| `requestMode`      | —                                    | Same as above                                                                                                             |
| `platform`         | `desktopWorkbench` (module constant) | Detected from runtime environment rather than passed as a prop                                                            |
| `fullScreen`       | `data-window-full-screen`            | Tracks the native macOS window state and controls title bar clearance.                                                    |
| `panes`            | `directory` + `useLayout`            | Code builds panes from core directory and layout tree                                                                     |
| `viewer`           | `WorkbenchTabStatus` (tab bar)       | Derived from live viewers and shown on demand at the right end of the tab bar                                             |
| `filesToggle`      | Not implemented                      | Files rail toggle at the right end of the tab bar while the rail is closed (decision 0081); the Files rail is not started |
| `sidebarCollapsed` | `DeskShell.sidebarCollapsed`         | Shows the Space folder and name on the left of the top bar when collapsed                                                 |
| `tabCreateOpen`    | `TabCreateMenu`                      | Dropdown open state for the current Space's tab bar                                                                       |
| `scratchRunning`   | `ScratchEntry`                       | Foreground activity indicator for a hidden Scratch terminal in the Create menu                                            |
| `offlineMachine`   | Board sample                         | A disconnected remote machine keeps its target-scoped status                                                              |
| `offlineFor`       | Board sample                         | Target-specific interruptions use their own status and recovery controls                                                  |
| `dimMain`          | `WorkbenchLayer`                     | The foreground panes dim when the connection notice becomes visible                                                       |
| `workNotice`       | Workbench connection banner          | One notice above the pane area, including recovery actions for persistent failures                                        |
| `grid`             | —                                    | Board-only overview grid helper; code renders from the layout tree                                                        |
| `diffStats`        | —                                    | Diff stats are not yet implemented in code (decision 0038)                                                                |
| `explainerEntry`   | Pending                              | Sidebar link after Inbox; the reference selects it in Explainers and shows the dot when opening was deferred (0146).      |
| `inbox`            | —                                    | Board-only Inbox states cover pinning and row menus (SIGO-278) and public Explainer requests under Needs you (0146).      |
| `paneProps`        | —                                    | Board-only overlay for demo PaneCard states                                                                               |
| `toast`            | `sonner` `toast`                     | Undo-close notice (decision 0152): `closed-notice.tsx` on the shared toast, centered on the workbench beside the sidebar  |
| `workEmpty`        | —                                    | Empty work area for no core or no terminals (decision 0080); not implemented yet (SIGO-404)                               |
| `bots`             | —                                    | Bots section, Inbox bot tasks, and footer are not yet implemented (SIGO-309)                                              |
| `workspaces`       | —                                    | Footer Workspaces entry and Inbox Task rows are not yet implemented (decision 0069)                                       |
| `workspacesActive` | —                                    | Highlights the footer Workspaces entry; not yet implemented (decision 0069)                                               |
| `botSelected`      | —                                    | Highlighting active bot conversation in sidebar is not yet implemented (SIGO-309)                                         |
| `botAdd`           | —                                    | Board-only helper to prepend a newly created bot                                                                          |
| `computerNotice`   | `useDegradedModules`                 | Attention dot on the footer Settings button while a module of this computer is degraded (decision 0152)                   |

## Tokens

- `surface-ground`: window background (`#050507` dark, `#EEEEF0` light; decisions 0021 / 0138 / 0156)
- `surface-vibrancy`: floating sidebar translucent material
- `elevation-sidebar`: sidebar hairline border and soft shadow
- `surface-float` + `elevation-rest` + `line-hair`: selected tab (decision 0086)
- `fill-regular`: search field background
- `radius-panel`: sidebar and pane card corner radius
- `radius-row`: sidebar row corner radius
- `surface-pane`: focused pane card surface in multi-pane grids (decision 0138)
- `surface-pane-dim`: unfocused pane card surface (decision 0138)
- `surface-pane-solo`: sole visible pane card surface (decision 0138)
- `surface-card`: tooltip surface
- `elevation-lift`: `workNotice` shadow
- `fill-selected`: selected sidebar row
- `fill-hover`: unselected tab hover
- `fg`: primary text
- `fg-muted`: secondary sidebar text
- `fg-subtle`: group headers and counts
- `line`: keycap border and the nesting guide for worktrees and helpers
- `accent`: primary buttons and links
- `fg-on-accent`: primary button text
- `status-attention`: Inbox `Needs you` icon
- `status-active`: `In progress` icon in tabs, pane headers, and the sidebar spinner
- `status-done`: `Done` icon
- `danger`: offline and error states

## Accessibility

- Sidebar is `aside` with `aria-label="Inbox and Spaces"`; tab bar uses `role="tablist"` with `role="tab"` + `aria-selected`.
- Each pane card follows `pane-card.spec.md`; dimmed main area is `aria-hidden` and non-focusable when `dimMain` is true.
- `workNotice` uses `role="alert"`; icon buttons have `aria-label` (`Collapse sidebar`, `New tab`, `Settings`, `Account & devices`).

## Do not

- Do not draw shell divider lines or add custom wallpaper behind the shell.
- Use font weight for unread Inbox rows (decision 0009). The Explainers navigation link has its own unread dot (decision 0146).
- `workNotice` is non-blocking: do not use `elevation-modal` or a scrim, and use `danger` (not amber) for its warning icon.
- Do not write literal color values.

## Deviations

Recorded under `DeskShell` in the manifest (SIGO-141):

- `DeskShell` only owns the outer grid, `sidebarCollapsed`, and `dimMain`; `focus`, `panes`, `viewer`, `offlineMachine`/`offlineFor`, and `grid` come from data/context, `platform` from `WorkbenchContext`, and `workNotice` via the `WorkbenchArea` `notices` slot.
- Bots section, Inbox bot tasks, and plan tag are not yet implemented (SIGO-309).
- Chat view (`claudeView=chat`, `requestMode`) is not yet implemented.
- Computer rows (decision 0157) carry two states the board does not draw: a cloud computer shows a cloud glyph in the mark slot with its status dot after the name, and a computer waiting for approval shows an attention dot there. The worktree entry (`Open or create worktree`, also not on the board) sits beside `+` and shows the same way, on hover and keyboard focus; on touch screens both stay visible. Collapsing a computer is kept for the session in the sidebar, like the section toggles, and is not saved across reloads.
- Sidebar right-click menus follow the `DeskSidebarMenus` board (decision 0160); its manifest record lists where they differ. The Inbox row menu leaves out Pin until Inbox rows draw the pin and a Pinned section (SIGO-278). Inbox helper rows and Bot task rows have no menu of their own.
