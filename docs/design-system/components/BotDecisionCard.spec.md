---
board: BotDecisionCard
---

# BotDecisionCard (Pending Implementation)

The card inside a bot conversation that asks the user for a decision or configuration: four decision variants (`question`, `guardrail`, `delivery`, `failed`) plus a `setting` card. The same card is reused in bot conversations, queue triage, and full-screen mobile card views. Board [BotDecisionCard](../../design/BotDecisionCard.dc.html), design decision [0050](../../design/decisions/0050-bot-chat-and-cards.md); move next to the component and add `component:` once implemented.

## Structure

- Root: `section` with `aria-label` formatted as `<kind> <id> <title>`, exposing `data-kind` and `data-state`. Desktop uses radius 12 (`radius-card`), padding 14, `elevation-rest` with a 0.5px `line-hair` border; buttons, quick options, and `Open terminal` are capsules (secondary actions and options use `surface-float`), while block content (preview row, code block, thumbnails) uses radius 6 (`radius-inner`, decisions 0055 and 0056). iOS uses radius 22, padding 16, and 44pt buttons.
- Header: kind label (icon + text; `status-attention` for Needs you variants, `danger` for Error/failed, `fg-muted` for setting), monospace task ID, title, and elapsed time on the right; delivery cards also show `+N −M` and desktop `Open terminal`.
- Body by kind: `question` shows the prompt plus 1–3 quick options; `guardrail` shows a tinted amber rule block, a terminal command block (`Will run`), and one environment line; `delivery` shows a 3–5 bullet summary, acceptance criteria checklist, check pills, QA screenshot/recording thumbnails, live preview row, and changed files list (opening the read-only diff from decision 0038); `failed` shows the reason, what was tried, and log location; `setting` shows a single configuration item (bind repository or connect service).
- Footer: `Reply` on the left (sends a quoted reply to the task's execution), action buttons on the right. Desktop arranges actions horizontally with the primary action on the far right carrying `⌘⏎`; iOS stacks full-width buttons vertically with the primary action on top.

## Variants

- `platform=desk`: Desktop / Web.
- `platform=ios`: iOS with larger type and touch targets; `Open terminal` joins the button group.

## States

- `platform`: desk / ios
- `kind`: question / guardrail / delivery / failed / setting
- `state`: open / resolved / resolvedElsewhere / stale
- `preview`: ready / unavailable / asleep
- `viewer`: owner / reviewer / teammate
- `cause`: task / model / interrupted (only on `failed` cards; decision 0122)
- `focused`: true / false (decision 0173)

`resolved` collapses to one line (`You approved merge · 2m ago`); `resolvedElsewhere` uses a phone icon (`Approved merge on iPhone`); `stale` keeps the full card dimmed to `surface-card-dim`, drops amber styling, shows the stale reason at top, and disables all buttons. `preview` applies only to delivery cards: `ready` offers `Open preview`, `unavailable` states why without a button, and `asleep` offers `Wake & preview`.

## Props mapping

| Board      | Code            | Notes                                                                                                                                                                                                                                                                                                                 |
| ---------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | —               | Pending: separate Web and Mobile components                                                                                                                                                                                                                                                                           |
| `kind`     | —               | Pending: card kind                                                                                                                                                                                                                                                                                                    |
| `state`    | —               | Pending: card lifecycle state                                                                                                                                                                                                                                                                                         |
| `preview`  | —               | Pending: live preview state for delivery cards                                                                                                                                                                                                                                                                        |
| `viewer`   | —               | Not yet implemented (SIGO-391, decision 0067): `owner` shows Open terminal and the live preview; `reviewer` and `teammate` get a private-preview row; only `owner` and `reviewer` see `Request changes…` / `Accept`                                                                                                   |
| `cause`    | `payload.cause` | `error` cards (decision 0122): absent or `task` is the failed task card; `model` (label `Error`) shows the cause, the agent's last output, and `Open model settings` / `Retry`; `interrupted` quotes the unanswered message with `Dismiss` / `Retry`; Retry answers `retry`, the Host daemon resends the same message |
| `focused`  | —               | Pending: the card with the keyboard focus has the `line-focus` ring and is the only one that shows `⌘⏎` (decision 0173). Web already limits the keys to the focused card, but shows them on every card                                                                                                                |
| `taskId`   | —               | Pending: Task id shown on delivery and question cards, with the Space key (`PAY-41` default; ADR-0033)                                                                                                                                                                                                                |
| `item`     | —               | Pending: setting card item (`repo` or `connect`)                                                                                                                                                                                                                                                                      |

## Tokens

- `surface-card`: card surface
- `surface-card-dim`: stale card surface, preview row, thumbnail background
- `status-attention`: Needs you kind label
- `status-attention-ring`: guardrail card border
- `status-attention-dim`: guardrail rule block background
- `danger`: failed label, `Cancel task`
- `accent`: primary button, selected setting ring, links
- `fg-on-accent`: primary button label
- `status-done`: satisfied acceptance criteria, passed checks
- `fg-diff-added`: diff `+N`
- `fg-diff-removed`: diff `−M`
- `surface-terminal`: guardrail command block background
- `fg-terminal`: command block text
- `fill-chip`: check pills
- `fill-faint`: stale reason bar, disabled primary button
- `fg-disabled`: disabled button label
- `elevation-rest`: desktop card shadow, secondary button and option shadow
- `line-hair`: desktop card hairline border
- `surface-float`: desktop secondary buttons, quick options, `Open terminal` background
- `radius-card`: desktop card corner radius
- `radius-inner`: desktop block content corner radius

## Accessibility

Root is a `section` with a complete `aria-label`; acceptance criterion icons carry `role="img"` with `Satisfied` / `Unverified`; approval buttons declare `aria-keyshortcuts="Meta+Enter"`. Stale card buttons are `disabled` and screen readers announce the stale reason.

## Do not

- Guardrail and delivery approvals must never trigger on bare `⏎` (desktop requires `⌘⏎`; mobile forbids swipe approval per decision 0014).
- Amber is reserved for `Needs you`; use `danger` for failed cards and neutral styling for settings.
- Do not use emoji or cartoon illustrations; icons must be inline stroke SVGs (decision 0019).
- Never expose the internal word `Run` in card copy or button labels.

## Deviations

None (not yet implemented).
