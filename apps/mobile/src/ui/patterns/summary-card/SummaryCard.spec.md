---
component: apps/mobile/src/ui/patterns/summary-card/SummaryCard.tsx#SummaryCard
---

# SummaryCard

Summary card for each row in mobile `Inbox` (decision 0036): status dot, title, question or latest summary, elapsed time, worktree / computer metadata, and optional footer actions outside the primary tap target. Implements the summary cards in [IOSInbox](../../../../../../docs/design/IOSInbox.dc.html) and [AndroidInbox](../../../../../../docs/design/AndroidInbox.dc.html); it is an in-page composite without a standalone `Component ·` board.

## Structure

- Root card: horizontal margin 16, vertical margin 4, 1px transparent border switching to `status-attention-ring` on `Needs you`. Radius 20 on iOS / 16 on Android, `surface-card` fill, `overflow: hidden`.
- Sidebar selected state: layers `accent-dim` over `surface-sidebar`, keeping the amber ring and original body colors.
- Primary tap target: `Pressable` with padding 14 (iOS) / 16 (Android), vertical gap 8, containing the header and request/summary text.
- Header: leading Space tile plus two lines—title row (`UnreadTitle` + iOS status dot + elapsed time) and metadata row (Android status dot + optional tag + metadata text). Metadata truncates to one line while elapsed time never shrinks. Unread titles use weight 700; read titles use 500.
- Request / summary: on `Needs you`, renders in `text-callout` (16/21pt iOS, 16/24sp Android), up to 3 lines in `fg` with a `?` prefix; other states use `text-body`, up to 2 lines in `fg-request`.
- Footer: optional slot outside the primary `Pressable`, top gap 12, matching horizontal and bottom padding. Five reply keys sit on one row (equal width, `esc` 1.2×), min height 44 (iOS) / 48 (Android) with 2pt horizontal hit slop and optional helper hint below (gap 8). Tapping keys never triggers card navigation.

## Variants

- `platform=ios`: radius 20, padding 14, header gap 10, status dot on the title row.
- `platform=android`: radius 16, padding 16, header gap 12, status dot on the metadata row (selected automatically via `useMobilePlatform()`).
- `variant=sidebar`: wide-window sidebar rows inset 8pt horizontally with `RAD.card` (14pt) corners; tint layer rounds independently while unselected cards stay on `surface-card`.

## States

- `attention`: false / true. Adds amber ring, 3-line `fg` request copy, and `status-attention` timestamp.
- `selected`: false / true. Layers `accent-dim`.
- `dimmed`: false / true. Drops card opacity to 55% strictly for offline computers; never used for observing or other unavailable states.
- `disabled`: false / true. Disables card press, sets `accessibilityState.disabled`, and disables keys/actions without extra visual dimming.
- `replyKeys` / `footer`: renders the action slot only when keys or footer hint are present.

Empty `time` hides the timestamp; `null` `request` hides the request line.

## Props mapping

No board state attributes; code entry points are listed below.

| Slot                    | Code                                                                 | Notes                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Leading tile            | `leading`                                                            | `SpaceTile`                                                                                                            |
| Title                   | `title`                                                              | `UnreadTitle`, fills remaining title row width                                                                         |
| Status dot              | `status`                                                             | `StatusDot` (In progress: 3 ping pulses on entry, then static per ADR-0049); placement differs between iOS and Android |
| Elapsed time            | `time`                                                               | Formatted duration; hidden when empty                                                                                  |
| Question / last summary | `request`                                                            | Hidden when `null`                                                                                                     |
| Metadata tag            | `tag`                                                                | Optional `Tag`                                                                                                         |
| Metadata text           | `meta`                                                               | Worktree directory, helper, computer name                                                                              |
| Reply keys / footer     | `replyKeys` / `footer`                                               | Callers supply key labels, a11y names, handlers, and hints                                                             |
| Press / long press      | `onPress` / `onLongPress`                                            | Screen decides navigation or quick reply                                                                               |
| Accessibility           | `accessibilityLabel` / `accessibilityState` / `accessibilityActions` | Supplied by the screen                                                                                                 |

## Tokens

- `surface-card`: standard card background
- `surface-sidebar`: sidebar selected base (falls back to `surface-canvas`)
- `status-attention-ring`: `Needs you` border
- `accent-dim`: selected tint
- `fg`: title and `Needs you` request text
- `fg-request`: non-attention summary text
- `fg-subtle`: metadata and neutral timestamps
- `status-attention`: `Needs you` prefix and timestamp
- `text-title`: title typography (17/22pt iOS, 16/24sp Android)
- `text-body`: summary typography (15/20pt iOS, 14/20sp Android)
- `text-label`: timestamp and metadata (13pt iOS, 12sp Android)
- `fill-key`: reply key fill

## Accessibility

- The card body is a `button` with screen-assembled accessibility label (title, unread, muted, state, kind, question, metadata) and `accessibilityState` (`disabled`, `selected`).
- Screens may add `accessibilityActions` (such as `reply`) so screen-reader users do not have to target footer keys individually.
- Footer reply keys sit outside the card `Pressable` in reading order after the body; each key declares `button`, label, and `busy`/`disabled`.
- Unavailable (`disabled`) cards disable press and actions without relying on color or opacity alone.

## Do not

- Do not write literal color values; use tokens.
- Do not dim unfocused cards (decision 0023); `dimmed` is strictly for offline computers.
- Do not use blue for `Needs you`; use `status-attention*` (decision 0008).
- Do not nest footer buttons inside the card `Pressable`.
- Do not infer agent state or Space names; leave blank or degrade cleanly when missing.

## Deviations

None here. Known deviations from `IOSInbox` / `AndroidInbox` (missing real Space/worktree mapping and non-blocked summary text) are tracked in the manifest under SIGO-204.
