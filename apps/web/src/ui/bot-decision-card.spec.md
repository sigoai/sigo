---
component: apps/web/src/ui/bot-decision-card.tsx#BotDecisionCard
---

# BotDecisionCard

Unified interactive DecisionCard rendered inside Bot conversations, Inbox attention flows, and Queue mode (`Handle one by one`). Implements the `BotDecisionCard` design board and Decisions [0024](../../../../docs/design/decisions/0024-pane-needs-attention-ring.md), [0050](../../../../docs/design/decisions/0050-bot-chat-and-cards.md), [0055](../../../../docs/design/decisions/0055-desktop-macos-native-style.md), and [0056](../../../../docs/design/decisions/0056-concentric-radius-scale.md).

## Structure

- Root: `<section data-slot="bot-decision-card" data-kind="..." data-state="...">` capped at `max-w-160` (640px).
- Open / Stale layout:
  - Header: semantic kind icon + label, monospace `#N` task tag, truncated title, optional diff counts / elapsed meta, and optional `"Open terminal"` capsule button.
  - Optional stale banner (`bg-fill-faint`, `rounded-inner`) when expired or superseded.
  - Kind-specific body (`Question` quick options 1–3, `Guardrail` trigger rule box + command block, `Error` summary + tried list + log reference, `Delivery` summary + criteria + checks + live preview, `Setting` prompt).
  - Footer: left `"Reply"` action for quoted replies + right-aligned variant action capsules.
- Settled layout (`resolved` / `resolvedElsewhere`): single collapsed hairline row (`rounded-card`) with green check circle or device icon, summary copy (`"You approved ..."` or `"Approved on <Device>"`), `#N`, and relative timestamp.

## Variants

- `question`: 1–3 quick options as 32px `fill-faint` rows (`radius-row`, `fill-hover` on hover, no outline; decision [0148](../../../../docs/design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md)) + free-text quoted reply.
- `guardrail`: amber attention outline (`ring-status-attention-ring`), neutral rule box (`bg-fill-faint`; the header and ring carry the alert, decision 0148), one labelled block for each value that the approval uses (`bg-surface-terminal`, `"Pending action"` from an older Host daemon), and `"Open terminal"`, `"Decline with note…"`, `"Approve ⌘⏎"` actions.
  A value over 12 lines or 600 characters is cut with a mark; `Approve` and its key wait until `"Show full text"` was pressed, and the footer says so (board state `longText`). A new card version closes the text again.
- `error` (`failed`): danger header, failure summary, `"Tried so far"` bullet list, log link, and `"Cancel task"`, `"Try another approach…"`, `"Open terminal"` actions.
- `guardrail` caused by text from outside (`approvalCause`, decision 0200): the rule box and the line under the action use fixed plain words, and `"Open Bot settings"` leads to `"Start fresh…"` when the surface passes `onOpenBotSettings`.
- `delivery`: review summary, acceptance criteria checklist (filled green check for met, dashed circle for unverified), check chips, clickable QA screenshots/recordings thumbnail grid, authenticated live preview strip (`ready` | `unavailable` with reason | `asleep` with `"Wake and preview"`), clickable read-only change list (`+N −M`, `binary`/`oversized` markers, `"N more files"`), and `"Request changes…"`, `"Approve merge ⌘⏎"` (guarded against bare `Enter` under the main-branch Guardrail).
- `setting`: inline Bot configuration prompt with secondary `"Later"` and primary confirm buttons.

## States

- `open`: interactive card with active actions.
- `resolved`: collapsed single-line confirmation settled on the current device.
- `resolvedElsewhere`: collapsed single-line confirmation settled on another trusted device (device icon + `"on <Device>"`).
- `stale` (`expired` / `superseded`): muted `bg-surface-card-dim` surface, amber outline dropped, stale notice banner, all buttons disabled.

## Props mapping

| Board     | Code                                 | Notes                                                                                                                                                                                                               |
| --------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`    | `card.kind`                          | `question \| guardrail \| delivery \| error \| setting`                                                                                                                                                             |
| `state`   | `card.status` + `currentDeviceLabel` | `pending -> open`, `answered -> resolved \| resolvedElsewhere`, `expired \| superseded -> stale`                                                                                                                    |
| `preview` | `card.payload.previewState`          | `ready \| unavailable \| asleep` on `delivery`                                                                                                                                                                      |
| `viewer`  | —                                    | Not yet implemented (SIGO-391, decision 0067): `owner` shows Open terminal and the live preview; `reviewer` and `teammate` get a private-preview row; only `owner` and `reviewer` see `Request changes…` / `Accept` |

## Tokens

- `surface-card`: default card background surface
- `surface-card-dim`: stale/expired muted card surface and recessed inner wells
- `fill-regular` / `fill-strong`: secondary action capsule fill / hover, no outline or shadow (decision 0148)
- `surface-terminal`: command preview well inside Guardrail cards
- `line-hair`: hairline border and divider color
- `status-attention-ring`: amber outline on open Guardrail cards
- `fill-faint`: stale notice banner background
- `fill-chip`: passive check/tag chip fill
- `fg`: primary card text
- `fg-muted`: secondary metadata and body labels
- `fg-subtle`: tertiary timestamps and task tags
- `fg-disabled`: muted text on stale/expired cards
- `fg-on-primary`: primary action button label
- `fg-terminal`: command code text inside terminal well
- `fg-terminal-dim`: prompt glyph inside terminal well
- `status-attention`: amber icon and Guardrail header accent
- `status-done`: settled confirmation check and passed check indicators
- `danger`: failed header and destructive action accent
- `fill-primary`: primary action capsule fill (decision 0170)
- `accent`: picked option key and links; text actions (`Open terminal`, `N more files`, question `Back` / `Next` / `Send`) are underlined at rest (decision 0176)
- `radius-card`: outer card radius
- `radius-inner`: nested rule/command/stale banner radius
- `radius-capsule`: action pill and chip radius

## Accessibility

- Explicit `type="button"` on every action, `role="group"` on quick options, `aria-keyshortcuts="Meta+Enter"` on `Approve` / `Approve merge`.
- Guardrail approval explicitly requires click or `Cmd+Enter` (`Ctrl+Enter` on non-Mac); bare `Enter` is blocked on the Guardrail approve path.

## Do not

- Do not expose the internal word `"Run"` as a user-facing noun.
- Do not approve Guardrail cards on bare `Enter`.
- Do not hardcode colors, shadows, or pixel radii outside design tokens.
