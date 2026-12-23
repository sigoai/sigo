---
board: ChatThread
component: apps/web/src/ui/chat-background-strip.tsx#ChatBackgroundStrip
---

# ChatBackgroundStrip

The conversation's background work above the composer: background subagents, background commands and monitors, one row each, apart from the turn's own steps. Board [ChatThread](../../../../docs/design/ChatThread.dc.html) `activity=agents`, `activity=collapsed` and `status=open, activity=agents, plan=done`; design decision [0136](../../../../docs/design/decisions/0136-chat-background-strip.md), with the data rules of [0121](../../../../docs/design/decisions/0121-chat-background-work-runs-until-its-notice.md). [ChatThread](./chat-thread.spec.md) mounts it in the bottom stack, under the task board and above the composer, and draws the stream's row for a background subagent with `ChatBackgroundStartRow` from the same file.

## Structure

- Root: `section` named `Background work`, margin 0 / 12 / 8, flat like the task board: `surface-card`, a 1px inset `line-hair` ring, `radius-card`, no elevation, text 14 / 22 (`body-lg`). It rises in with the first item and leaves with the last (`presence.rise`).
- Row (one `li` per item, padding 0 / 12; from the second on, a `line-hair` divider inset 12px on both sides, `INSET_GROUP_DIVIDER_CLASS`): a `button` padded 8 / 0 with two lines 2px apart, and for a failed item a 24px round dismiss button beside it (`×`, `fg-subtle`, `fill-hover` on hover).
  - Line 1 (22px, gap 8): no mark (decision [0148](../../../../docs/design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md)); the name in `fg` 500 (the subagent's type, `Command`, or `Monitor`), the description in the lighter `fg-subtle`, truncated, then the facts in 12px `fg-subtle` with tabular figures (`danger` when failed), a 12px `fg-subtle` spinner while it runs, a 12px `status-done` check once finished, and a 10px chevron (none on a failed row).
  - Line 2: the latest action in 12 / 18 mono `fg-subtle`, truncated, under the name: a subagent's latest call (`Bash sed -n 20,30p …`), a command, a monitor's script, or how it failed.
  - Open: the row's details under it, 8px from the next divider: a subagent's nested tools and result (as its group opens to), or a command's or monitor's code surface and footer (as its tool row opens to).
- Folded: with three or more running items, one 36px summary `button` (padding 0 / 12, gap 10): `N running in the background` in `fg` 500, a 12px spinner and a chevron pointing up. Open, the chevron points down and the rows follow under a divider, at most 176px tall (about three rows), the rest scrolling.
- `ChatBackgroundStartRow`: the stream's row where a background subagent started, a tool line (14 / 20 `fg-subtle`, words first): `Started in background` (`danger` when it failed), `<type> · <task>`, truncated, a spinner while it runs and the chevron. It opens to the subagent's nested tools and result.

## Variants

None.

## States

- `requestMode`: options / question / terminal
- `status`: open / sent / loading / notStarted / unavailable / error
- `loadingOlder`: true / false
- `jumpToLatest`: true / false
- `activity`: none / agents / collapsed
- `plan`: none / open / folded / done
- `next`: none / next / home
- `notice`: none / stop / send / answer / setting

Only `status=open` with `activity` agents or collapsed draws the strip; the other axes belong to [ChatThread](./chat-thread.spec.md). `agents`: two running subagents, one row each. `collapsed`: four running, folded to the summary row. `plan=done`: after the turn ended, one subagent still running, a command that just finished (`Finished · 8m 12s` and a check; the row leaves a few seconds later) and a failed monitor (`Failed` in `danger`; it stays until dismissed). Finished and failed rows do not count toward folding.

## Props mapping

| Board          | Code                                                        | Notes                                                                                                                                                                                   |
| -------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requestMode`  | —                                                           | ChatThread only                                                                                                                                                                         |
| `status`       | —                                                           | ChatThread mounts the strip while the conversation is `open`                                                                                                                            |
| `loadingOlder` | —                                                           | ChatThread only                                                                                                                                                                         |
| `jumpToLatest` | —                                                           | ChatThread only                                                                                                                                                                         |
| `activity`     | `items`                                                     | The conversation's background subagents (`subagent` entries with `background`) and background calls (`tools` with `background`), folded turns included; folded from three running items |
| `plan`         | `items`                                                     | `done` draws ended items: ChatThread keeps an item it saw running until it leaves (finished or stopped, after 4s) or is dismissed (`onDismiss`, failed)                                 |
| `onTerminal`   | —                                                           | ChatThread only                                                                                                                                                                         |
| `bare`         | —                                                           | ChatThread only                                                                                                                                                                         |
| `next`         | None yet (Decision 0169)                                    | What comes next, above the message field: `Next: <name>` or `Back to Home`                                                                                                              |
| `notice`       | None (Desktop only: `apps/desktop/src/chat/ChatNotice.tsx`) | Why the last Chat action did not happen, above the message field                                                                                                                        |

`items` come from `useChatBackground(entries)` in the same file: every running item, plus each item seen running here that has ended since. Work that had already ended when the thread first saw it is history and never shows, so loading a conversation does not flash old finishes. The facts read `N tools · 6m 34s` for a running subagent (`toolCount` and `durationMs`, the time as of its latest record), nothing for a running command or monitor (Chat has no clock of its own), `Finished · 8m 12s` (from the call to the notice), `Failed`, or `Stopped` (the agent's `TaskStop`).

## Tokens

- `surface-card`: strip fill
- `line-hair`: ring and row dividers
- `radius-card`: strip corners
- `radius-capsule`: dismiss button
- `radius-row`: stream row
- `fg`: name, summary row text
- `fg-muted`: description, `Started in background`
- `fg-subtle`: descriptions, facts, latest action, spinners, chevrons, dismiss icon
- `status-done`: finished check
- `danger`: failed mark and `Failed`
- `fill-hover`: dismiss hover, open stream row
- `line-focus`: keyboard focus ring
- `font-mono`: latest action

## Accessibility

- The strip is a `section` named `Background work`. Each row is a `button` named by its own text (name, description, facts, `running` for screen readers while it runs, then the latest action), so the visible text is its name (WCAG 2.5.3), with `aria-expanded` when it has details to open; marks, dots, checks and chevrons are `aria-hidden`.
- The summary row is a `button` with `aria-expanded`, named `N running in the background`. The dismiss button is named `Dismiss <name>` with a `Dismiss` tooltip.
- The stream row is a `button` (plain text with nothing to open) named `Started in background <type> · <task>, running`.

## Do not

- Do not put a background subagent's live progress back in the turn's calls; the stream keeps one row where it started.
- Do not show work that ended before the thread saw it run, and do not take a failed row away on a timer.
- Do not count finished or failed rows toward folding.
- Do not write literal color values; the finished check goes through `statusTone`.

## Deviations

- A running command or monitor shows no elapsed time: Chat has no clock of its own and Claude Code reports nothing until the task ends. A running subagent's time is as of its latest record.
- A monitor's line 2 is its script while it runs: Claude Code's monitor events carry only the task id, not the call, so they are not linked to the row.
