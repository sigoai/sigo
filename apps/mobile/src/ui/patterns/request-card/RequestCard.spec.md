---
board: RequestCard
component: apps/mobile/src/ui/patterns/request-card/RequestCard.tsx#RequestCard
---

# RequestCard (iOS)

Neutral card pinned above the mobile Chat composer, the same card as the first one on Home, whenever an agent is blocked waiting for human input, or asked a question without stopping and still works (Codex's async question, decision [0131](../../../../../../docs/design/decisions/0131-chat-request-card-one-shape-from-agent-adapters.md); no wait time then). Board [RequestCard](../../../../../../docs/design/RequestCard.dc.html) (`platform=ios`), reused by mobile [ChatThread](../chat-thread/ChatThread.spec.md) (`IOSChat`); desktop uses Web [RequestCard](../../../../../web/src/ui/request-card.spec.md). Design decisions [0031](../../../../../../docs/design/decisions/0031-chat-request-card.md) and [0034](../../../../../../docs/design/decisions/0034-chat-ios.md).

## Structure

- Root: accessibility label `Waiting for reply`, `surface-card` fill, no border or shadow, radius 26, padding 16 / 18 / 18.
- No header: in a chat, who and where are on the screen, how long it has waited is on Home, and what waits next comes after the answer (rules A1 and A11 of [answering](../../../../../../docs/design/rules/answering.md)).
- Question: 20 / 26, weight 600.
- Response area, 16 below: in `options`, `longOptions` and `question` mode, full-width option rows 8 apart (min height 50, radius 16, `fill-strong`, 17 / 22 weight 500), all alike, with the whole label and no key number (rules A2, A5, T11), then `Open terminal` as plain text (48pt, 16 / 22, `fg-muted`). `Other reply…` is not a row: it is the message field right below the card. In `terminal` mode, the reason (16 / 22, `fg-muted`) and one filled `Open terminal`.
- `notSent`: `Not sent. MacBook Pro did not reply.` in `danger` (15 / 20) between the question and the options, which can be pressed again (rule A14).

## Variants

- `platform=ios` and `platform=android`: this component. Android has the same card and words with Material sizes: Roboto, radius 24, question 22 / 28 weight 500, 16pt options, 48dp buttons and options, `sigo-android.css` values.
- `platform=desk`: Web `RequestCard` (not rendered by Mobile).

## States

- `platform`: desk / ios / android
- `requestMode`: options / longOptions / question / terminal / notSent / approval / approval-expired / approval-unavailable
- `settled`: true / false

Derived from whether `options` is passed: `terminal` when option text is unavailable, `options` once structured options arrive (SIGO-320).

A Chat bridge's permission request ([0106](../../../../../../docs/design/decisions/0106-bridge-permission-card.md)) uses `options` mode with the protocol's options and draws the tool it asks about as its Chat `ChatToolRow` between the question and the options, open to an edit's change and without a status mark.

`settled` replaces the options with who answered and the chosen answer (`Answered on MacBook Pro`, then `Mark as unverified`) under the question in `fg-muted`; it takes no tap and then leaves (rule A13, decision [0092](../../../../../../docs/design/decisions/0092-request-card-answered-elsewhere.md)).

## Operation approvals

The Inbox places `OperationApprovalCard` under Needs you. The neutral card shows the requested action, agent, originating Computer, and target. Pending Requests offer Decline and Approve. After a decision, the status remains visible briefly across clients. Expired and unavailable Requests show their status in the same position. The Host daemon owns the decision and the resulting operation.

## Props mapping

| Board         | Code                  | Notes                                                                              |
| ------------- | --------------------- | ---------------------------------------------------------------------------------- |
| `platform`    | —                     | This component is `ios` or `android`, by the device it runs on                     |
| `requestMode` | `options`             | Present selects `options`; omitted selects `terminal`                              |
| `settled`     | —                     | Not implemented yet: answered on another device or in the terminal (decision 0092) |
| `waited`      | `waitedSince` + `now` | Desktop only on the board; Home shows how long it has waited                       |
| `question`    | `question`            | Same name                                                                          |
| `textScale`   | —                     | The largest text size; the system scales text in code                              |
| `options`     | `options`             | Same name (`{ key, text }`); tapping invokes `onKey(key)`                          |
| —             | `tool`                | A Chat bridge's permission request: the tool's Chat row, open to its change (0106) |
| `onTerminal`  | `onTerminal`          | Same name: `Open terminal` opens the terminal screen                               |

Code also accepts `onKey` to emit the selected option key in `options` mode (existing keypad mode follow-up in SIGO-319).

## Tokens

- `surface-card`: card background
- `fg`: question and option text
- `fg-muted`: reason, option descriptions, settled question, `Open terminal` as plain text
- `fg-subtle`: who answered, expired and unavailable notes
- `fill-strong`: option rows, `Decline`
- `fill-primary`, `fg-on-primary`: `Approve`, and `Open terminal` when it is the only button
- `danger`: `Not sent`

## Accessibility

- Root announces `Waiting for reply`, and `Answered` when settled.
- Option buttons announce their text.
- `Open terminal` exposes the `link` role. Options are at least 50pt high, `Open terminal` 48pt.

## Do not

- Never infer or highlight any option (decision 0031).
- The card has no status color: its words say that it waits (rule A15).
- Never write directly to terminals from this component; emit keys via `onKey`.
- Do not write literal color values.

## Deviations

None.
