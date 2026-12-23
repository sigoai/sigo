---
board: RequestCard
component: apps/mobile/src/ui/patterns/request-card/RequestCard.tsx#RequestCard
---

# RequestCard (iOS)

Amber card pinned above the mobile Chat composer whenever an agent is blocked waiting for human input, or asked a question without stopping and still works (Codex's async question, decision [0131](../../../../../../docs/design/decisions/0131-chat-request-card-one-shape-from-agent-adapters.md); no wait time then). Board [RequestCard](../../../../../../docs/design/RequestCard.dc.html) (`platform=ios`), reused by mobile [ChatThread](../chat-thread/ChatThread.spec.md) (`IOSChat`); desktop uses Web [RequestCard](../../../../../web/src/ui/request-card.spec.md). Design decisions [0031](../../../../../../docs/design/decisions/0031-chat-request-card.md) and [0034](../../../../../../docs/design/decisions/0034-chat-ios.md).

## Structure

- Root: accessibility label `Waiting for reply`, `status-attention-dim` fill, 0.5pt `status-attention-ring` border, radius 22 (`grouped`), padding 12 / 14 / 14, vertical gap 8.
- Header (13 / 18): `Needs you` icon, wait label (`status-attention`, weight 600, computed from `waitedSince` and `now`), flex spacer, `N more` link back to Inbox (omitted when `others === 0`).
- Question: 17 / 22, weight 600.
- Response area: in `options` mode, full-width option buttons (min height 44, radius 12, `fill-key`, `fill-key-active` when pressed) with leading monospace key and the whole 17pt option label, which wraps with its key on the first line (decision [0173](../../../../../../docs/design/decisions/0173-answers-that-cannot-go-wrong.md)); in `terminal` mode, no option buttons—only a hint (`Options are in the terminal — review there before replying`, 15 / 20, `fg-muted`). Both modes end with a 44pt `Handle in terminal` link (`accent`, underlined). Neither mode highlights a default option or renders bare `1` `2` `3` `⏎` `esc` buttons (decision [0057](../../../../../../docs/design/decisions/0057-mobile-inbox-cards-match-desktop.md)).

## Variants

- `platform=ios`: this component.
- `platform=desk`: Web `RequestCard` (not rendered by Mobile).

## States

- `platform`: desk / ios
- `requestMode`: options / question / terminal / approval / approval-expired / approval-unavailable
- `settled`: true / false

Derived from whether `options` is passed: `terminal` when option text is unavailable, `options` once structured options arrive (SIGO-320).

A Chat bridge's permission request ([0106](../../../../../../docs/design/decisions/0106-bridge-permission-card.md)) uses `options` mode with the protocol's options and draws the tool it asks about as its Chat `ChatToolRow` between the question and the options, open to an edit's change and without a status mark.

`settled` turns the card neutral (`fill-faint`, `line-hair` ring) and replaces the options with who answered and the chosen answer, for example `Answered on iPhone · just now` with a `status-done` check; the card then leaves (decision [0092](../../../../../../docs/design/decisions/0092-request-card-answered-elsewhere.md)).

## Operation approvals

The Inbox places `OperationApprovalCard` under Needs you. The neutral card shows the requested action, agent, originating Computer, and target. Pending Requests offer Decline and Approve. After a decision, the status remains visible briefly across clients. Expired and unavailable Requests show their status in the same position. The Host daemon owns the decision and the resulting operation.

## Props mapping

| Board         | Code                  | Notes                                                                               |
| ------------- | --------------------- | ----------------------------------------------------------------------------------- |
| `platform`    | —                     | Separate Web and Mobile components; this component is always `ios`                  |
| `requestMode` | `options`             | Present selects `options`; omitted selects `terminal`                               |
| `settled`     | —                     | Not implemented yet: answered on another device or in the terminal (decision 0092)  |
| `waited`      | `waitedSince` + `now` | Passes start and current timestamps; formats wait duration (`just now` under 1 min) |
| `question`    | `question`            | Same name                                                                           |
| `more`        | `others` + `onInbox`  | Remaining count; tapping invokes `onInbox` to return to Inbox                       |
| `options`     | `options`             | Same name (`{ key, text }`); tapping invokes `onKey(key)`                           |
| —             | `tool`                | A Chat bridge's permission request: the tool's Chat row, open to its change (0106)  |
| `onTerminal`  | `onTerminal`          | Same name: `Handle in terminal` opens the terminal screen                           |

Code also accepts `onKey` to emit the selected option key in `options` mode (existing keypad mode follow-up in SIGO-319).

## Tokens

- `status-attention-dim`: card background
- `status-attention-ring`: card border
- `status-attention`: icon and wait label
- `fg`: question and option text
- `fg-muted`: `N more` link
- `fg-subtle`: option keycap text
- `fill-key`: option button fill
- `fill-key-active`: pressed option fill
- `accent`: underlined `Handle in terminal` link and `Back` / `Next` / `Send` text actions
- `font-mono`: option keys
- `fill-faint`: settled card background
- `line-hair`: settled card ring
- `status-done`: settled check

## Accessibility

- Root announces `Waiting for reply`; decorative icon is hidden from screen readers.
- Option buttons announce key plus option text.
- `N more` and `Handle in terminal` expose `link` role, with 44pt hit targets for options and `Handle in terminal`.

## Do not

- Never infer or highlight any option (decision 0031).
- Amber is reserved for `Needs you`; never fill action buttons with amber.
- Never write directly to terminals from this component; emit keys via `onKey`.
- Do not write literal color values.

## Deviations

None.
