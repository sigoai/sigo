---
board: MainInboxPins
component: apps/desktop/src/inbox/InboxPanel.tsx#InboxPanel
---

# InboxPanel (Native macOS NSH)

Unified cross-computer sidebar Inbox section inside persistent `DeskShell` ([DeskShell.dc.html](../../../../docs/design/DeskShell.dc.html), [MainInboxPins.dc.html](../../../../docs/design/MainInboxPins.dc.html), `DU-004`, `SIGO-1105`).

## Structure

- Fills remaining sidebar height (`flex-1 min-h-0`) with an independent `<Scroll>` container.
- Header row provides a collapsible `Inbox` button (showing a red `Needs you` count pill badge when collapsed) and a trailing `Next` capsule button that auto-expands collapsed target groups.
- Groups render in strict canonical order: `Pinned` -> `Needs you` (incl. `Error`) -> `Done` -> `In progress` -> `Idle` -> `Snoozed` (default collapsed).
- Top-level rows (`30px`) render a `16px` brand/bot/task icon, Space or Bot name, bold-only unread title (Decision 0009), pin/mute icons, relative time, hover `...` action trigger, and trailing `StatusIndicator` (shared 3 FPS Braille spinner for `In progress`, solid dot under Reduce Motion).
- Nested sub-agent helper rows (`26px`, `depth >= 1`) render indented with rounded elbow guides and vertical continuation lines beneath their parent terminal.

## Variants

- `pins=pinned`: renders the `Pinned` group first with pin marks on pinned rows.
- `pins=menu`: right-click or hover `...` opens a native macOS `NSMenu` (`Pin` / `Unpin`, `Mark as read` / `Mark as unread`, `Remind in 1 hour`, `Mute` / `Unmute`; Decision 0156).
- `hasFallback`: renders fallback terminal list when no agent status has been reported yet.

## States

- `state`: pinned / rowMenu / reminder / closed

`reminder` and `closed` come from [Decision 0168](../../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md) (one tree instead of the Inbox) and are not in code yet.

Controls whether pinned Inbox rows are displayed in the `Pinned` group or with the row action menu open (native `NSMenu` on Desktop per Decision 0156).

## Props mapping

| Board   | Code                                                     | Notes                                                                                 |
| ------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `state` | `InboxPanelProps.inbox().entries[].pinned` & `popupMenu` | Pinned entries move into the leading `Pinned` group; row actions open native `NSMenu` |

## Tokens

- `surface-ground`: flat sidebar background
- `fill-regular` / `fill-hover`: `Next` capsule and row hover fill
- `fg` / `fg-muted` / `fg-subtle` / `fg-on-accent`: title, metadata, and badge typography
- `line`: helper elbow and continuation guide lines
- `status-attention` / `status-done` / `status-active`: canonical status indicators (via `StatusIndicator`)
- `radius-row` / `radius-inner` / `radius-capsule`: row, guide, and pill radii

## Accessibility

- Every interactive control provides `role`, `accessibilityLabel`, `accessibilityState`, `focusable`, and `Enter` / `Space` keyboard activation.

## Do not

- Do not render unread dots or unread badges on individual rows (use bold title weight only per Decision 0009).
- Do not render inline custom popover menus for desktop row actions (use native `NSMenu` via `popupMenu` per Decision 0156).
- Do not create per-row timers for `In progress` spinners (share the single 3 FPS Braille clock in `StatusIndicator`).
