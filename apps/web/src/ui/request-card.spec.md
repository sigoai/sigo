---
board: RequestCard
component: apps/web/src/ui/request-card.tsx#RequestCard
---

# RequestCard (Desktop)

The question an agent is blocked on, or one it asked without stopping while it still works (Codex's async question, decision [0131](../../../../docs/design/decisions/0131-chat-request-card-one-shape-from-agent-adapters.md); no wait time then), shown inside the Chat composer above its text field: elapsed wait time, the question, and response controls. Board [RequestCard](../../../../docs/design/RequestCard.dc.html) (`platform=desk`), placed by [ChatThread](./chat-thread.spec.md); iOS uses mobile [RequestCard](../../../mobile/src/ui/patterns/request-card/RequestCard.spec.md). Design decisions [0031](../../../../docs/design/decisions/0031-chat-request-card.md), [0116](../../../../docs/design/decisions/0116-chat-quiet-by-default.md), [0117](../../../../docs/design/decisions/0117-chat-task-board-and-status-line.md).

## Structure

- Root: `section aria-label="Waiting for reply"`, no frame of its own: the composer draws it and separates the question from its text field with a `line-hair` rule. Vertical gap 8.
- Header (12 / 16, 4px inset): the wait label alone (`Waiting for reply · 4 min`, computed from `waitedSince` and `now`), `fg-subtle`, weight 500; no icon (decision [0148](../../../../docs/design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md)). Desktop shows no count of other waiting terminals: the sidebar and Inbox count them (0116).
- Question: 15 / 22 (`body-xl`, the reply's size), weight 500, 4px inset.
- `options` mode: one 32px row per option, 2px apart (`radius-row`, transparent, `fill-hover` on hover): padded 8, the key in a 20px keycap (`radius-inner`, `fill-faint`, mono 11px `fg-muted`), then the truncated option text at 14px. The focused row has `fill-hover`: focus, never a recommendation (decision [0148](../../../../docs/design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md) dropped the `›`).
- Keys mode (no `options`): the terminal's last lines on `surface-terminal` (Quick reply's 12 fit without scrolling; a longer read stays scrolled to its end), read again every second while the card shows so an answered prompt never stays on it; when the agent gave no prompt text, only its window title (Codex's `Action Required | …`), the question line is left out once the lines are there. Then keycap buttons `1` `2` `3` `⏎` `esc`, the hint `Keys go directly to the terminal` (12 / 16, `fg-subtle`), and `Open terminal` on the right (capsule text button, `accent`, 12px weight 500).
- Terminal mode (`inTerminal`): only for a question Chat cannot answer, a Codex question with several questions or more than nine options: `This one can only be answered in the terminal` (12 / 16 `fg-subtle`), then `Open terminal` as a secondary button (28px, `radius-capsule`, `fill-regular`, 13px `fg` 500, `fill-strong` on hover; decision [0148](../../../../docs/design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md)).

## Variants

- `platform=desk`: this component.
- `platform=ios`, `platform=android`: mobile `RequestCard` (not rendered by Web).

## States

- `platform`: desk / ios / android
- `requestMode`: options / longOptions / question / terminal / notSent / approval / approval-expired / approval-unavailable
- `settled`: true / false

A Chat bridge's permission request ([0106](../../../../docs/design/decisions/0106-bridge-permission-card.md)) uses `options` mode with the protocol's options and draws the tool it asks about as its [ChatToolRow](./chat-tool-group.spec.md) between the question and the options: open to an edit's change, with no status mark and no `Open diff`.

Code derives the mode from whether `options` is passed and sets `data-request-mode` on the root. The card's content comes from headless `chatPrompt`, which reads what each agent's adapter reported (decision [0131](../../../../docs/design/decisions/0131-chat-request-card-one-shape-from-agent-adapters.md)); the card never knows which agent asked.

`settled` replaces the controls with who answered and the chosen answer, in the same place, for example `Answered on iPhone · just now` with a `status-done` check, or `Answered in the terminal` when the input came straight from the terminal; it then leaves (decision [0092](../../../../docs/design/decisions/0092-request-card-answered-elsewhere.md)). The answer line shows the key in its keycap (the matching option text when `options` are passed) or the text that was sent, and is omitted when unknown. Nothing settled can be pressed.

## Keyboard

- The first option holds the focus mark. When the request arrives while the keyboard is already in the same thread, the first option takes DOM focus; a pane in the background never takes it. It does not take it either while the message field has text, is composing, or was typed in within the last 1.5 seconds: the request then only shows and is announced, and the user moves to it (decision [0186](../../../../docs/design/decisions/0186-web-request-leaves-the-keyboard-to-a-writer.md)).
- ↑ ↓ move focus between the options, wrapping. `1`-`9` pick the option with that key: an option answered by `esc` (Codex's decline, decision [0131](../../../../docs/design/decisions/0131-chat-request-card-one-shape-from-agent-adapters.md)) shows `esc` in its keycap and is picked only by clicking or Enter. ⏎ picks the focused one. Esc does nothing here.
- The options are one tab stop (roving `tabindex`).

## Operation approvals

The Inbox places `OperationApprovalCard` under Needs you. The neutral card shows the requested action, agent, originating Computer, and target. Pending Requests offer Decline and Approve. After a decision, the status remains visible briefly across clients. Expired and unavailable Requests show their status in the same position. The Host daemon owns the decision and the resulting operation.

## Props mapping

| Board         | Code                  | Notes                                                                                 |
| ------------- | --------------------- | ------------------------------------------------------------------------------------- |
| `platform`    | —                     | Separate Web and Mobile components; this component is always `desk`                   |
| `requestMode` | `options`             | Present selects `options`; omitted selects keys mode (see Deviations)                 |
| `settled`     | `settled`             | `{ device, answer? }`: `device` null reads `Answered in the terminal`                 |
| `waited`      | `waitedSince` + `now` | Passes start and current timestamps; formats `Waiting for reply · N min` (`just now`) |
| `question`    | `question`            | Same name                                                                             |
| `textScale`   | —                     | iOS only: the largest text size                                                       |
| `options`     | `options`             | Same name (`{ key, text }`); a press invokes `onKey(key)`                             |
| `onTerminal`  | `onTerminal`          | Same name: `Open terminal` switches back to Terminal view                             |
| —             | `tool`                | A Chat bridge's permission request: the tool's Chat row, open to its change (0106)    |
| —             | `tail`                | Keys mode: the terminal's last lines, exactly as the agent drew them                  |

## Tokens

- `fg`: question and option text
- `fg-muted`: keycap text
- `fg-subtle`: wait label, keys mode and terminal mode hints
- `fill-regular` / `fill-strong`: terminal mode's `Open terminal` and its hover
- `fill-faint`: keycaps
- `fill-hover`: focused and hovered option, `Open terminal` hover
- `radius-row`: option rows
- `radius-inner`: keycaps
- `line-focus`: keyboard focus ring on keys and `Open terminal`
- `accent`: `Open terminal` text, underlined at rest (decision 0176)
- `surface-terminal`, `fg-terminal`: keys mode terminal lines
- `font-mono`: keycaps and terminal lines
- `status-done`: settled check

## Accessibility

- Root `section` has `aria-label="Waiting for reply"` (`Answered` when settled); decorative icons are `aria-hidden`.
- The settled header is a `role="status"` line, so the change is announced without moving focus.
- Option buttons expose key plus text as their accessible name; key buttons are labelled (`Send key 1`, `Send Enter`).

## Do not

- Never infer or highlight a recommended option (decision 0031); `fill-hover` marks focus only.
- Never write directly to the terminal from this component; emit keys via `onKey`.
- Do not write literal color values.

## Deviations

- Keys mode stays when `options` are absent (Claude Code and Codex requests, whose options exist only in the terminal): the terminal's last lines show them and the keys answer from Chat. The board's `terminal` mode offers only the hint and `Open terminal` (decision [0057](../../../../docs/design/decisions/0057-mobile-inbox-cards-match-desktop.md)); dropping the keys would stop Chat answering those agents. Tracked in SIGO-319.

Settled, the question uses `fg-muted` instead of the board's `fg-subtle`, which reads under 4.5:1 in dark (WCAG 1.4.3). So do the keycaps and the description of an option, which sit on a fill.
