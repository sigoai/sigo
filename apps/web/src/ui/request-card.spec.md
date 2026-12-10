---
board: RequestCard
component: apps/web/src/ui/request-card.tsx#RequestCard
---

# RequestCard (Desktop)

Amber card pinned above the Chat view composer whenever an agent is blocked waiting for human input, showing elapsed wait time, the question, and response controls. Board [RequestCard](../../../../docs/design/RequestCard.dc.html) (`platform=desk`), reused by [ChatThread](./chat-thread.spec.md); iOS uses mobile [RequestCard](../../../mobile/src/ui/patterns/request-card/RequestCard.spec.md). Design decision [0031](../../../../docs/design/decisions/0031-chat-request-card.md).

## Structure

- Root: `section aria-label="Waiting for reply"`, `status-attention-dim` background, `status-attention-ring` border, radius 12 (`radius-card`), padding 10 / 12 / 12, vertical gap 8.
- Header (12 / 16): `Needs you` icon, wait label (`status-attention`, `Waiting for reply · 4 min`, computed from `waitedSince` and `now`), flex spacer, `N more waiting` plus `⌘J` capsule keycap (`fill-regular`, omitted when `others === 0`).
- Question: paragraph text (13 / 20, weight 500).
- Response area: in `options` mode, full-width capsule option buttons (height 32, full radius, `surface-float` + `elevation-rest` + 0.5px `line-hair`) with a leading monospace key and truncated option text; in `terminal` mode, no option buttons—only a hint (`Options are in the terminal — review there before replying`, 12 / 16, `fg-subtle`). Both modes end with a right-aligned capsule text button `Handle in terminal` (`accent`). Neither mode highlights a default option or renders bare `1` `2` `3` `⏎` `esc` buttons (decision [0057](../../../../docs/design/decisions/0057-mobile-inbox-cards-match-desktop.md)).

## Variants

- `platform=desk`: this component.
- `platform=ios`: mobile `RequestCard` (not rendered by Web).

## States

- `platform`: desk / ios
- `requestMode`: options / terminal
- `settled`: true / false

A Chat bridge's permission request ([0104](../../../../docs/design/decisions/0104-bridge-permission-card.md)) uses `options` mode with the protocol's options and draws the tool it asks about as its [ChatToolRow](./chat-tool-group.spec.md) between the question and the options: open to an edit's change, with no status mark and no `Open diff`.

`requestMode=terminal` is used when option text is unavailable; `options` is used once structured options are available (SIGO-320). Code derives the mode from whether `options` is passed and sets `data-request-mode` on the root.

`settled` turns the card neutral (`fill-faint`, `line-hair` ring) and replaces the options with who answered and the chosen answer, for example `Answered on iPhone · just now` with a `status-done` check, or `Answered in the terminal` when the input came straight from the terminal; the card then leaves (decision [0092](../../../../docs/design/decisions/0092-request-card-answered-elsewhere.md)). Header and question keep their type; the answer line shows the key (the matching option text when `options` are passed) or the text that was sent, and is omitted when unknown. Nothing on a settled card can be pressed.

## Props mapping

| Board         | Code                  | Notes                                                                                 |
| ------------- | --------------------- | ------------------------------------------------------------------------------------- |
| `platform`    | —                     | Separate Web and Mobile components; this component is always `desk`                   |
| `requestMode` | `options`             | Present selects `options`; omitted selects `terminal`                                 |
| `settled`     | `settled`             | `{ device, answer? }`: `device` null reads `Answered in the terminal`                 |
| `waited`      | `waitedSince` + `now` | Passes start and current timestamps; formats `Waiting for reply · N min` (`just now`) |
| `question`    | `question`            | Same name                                                                             |
| `more`        | `others`              | Passes remaining count; hidden when 0                                                 |
| `options`     | `options`             | Same name (`{ key, text }`); clicking invokes `onKey(key)`                            |
| `onTerminal`  | `onTerminal`          | Same name: `Handle in terminal` switches back to Terminal view                        |
| —             | `tool`                | A Chat bridge's permission request: the tool's Chat row, open to its change (0104)    |

Code also accepts `onKey` to emit the selected option key in `options` mode (existing keypad mode follow-up in SIGO-319).

## Tokens

- `status-attention-dim`: card background
- `status-attention-ring`: card border
- `status-attention`: icon and wait label
- `fg`: question and option text
- `fg-muted`: `N more waiting` and keycap text
- `fg-subtle`: hint text and option keys
- `surface-float`: option button fill
- `elevation-rest`: option button shadow
- `fill-regular`: `⌘J` keycap fill
- `fill-hover`: option and `Handle in terminal` hover fill
- `line-hair`: option button hairline border
- `line-focus`: keyboard focus ring
- `accent`: `Handle in terminal` text
- `radius-card`: card corner radius
- `font-mono`: option keys
- `fill-faint`: settled card background
- `status-done`: settled check

## Accessibility

- Root `section` has `aria-label="Waiting for reply"` (`Answered` when settled); decorative status icon is `aria-hidden`.
- The settled header is a `role="status"` line, so the change is announced without moving focus.
- Option buttons expose key plus text as their accessible name.
- `Handle in terminal` is a `button`; `⌘J` uses `kbd`.

## Do not

- Never infer or highlight a recommended option (decision 0031).
- Amber is reserved for `Needs you`; never fill action buttons with amber.
- Never write directly to the terminal from this component; emit keys via `onKey`.
- Do not write literal color values.

## Deviations

- Implementation still supports bare `keys` mode (`1`-`3`, `⏎`, `esc` + `Handle in terminal`) when `options` are absent; replacing `keys` mode with the `terminal`-only hint per decision [0057](../../../../docs/design/decisions/0057-mobile-inbox-cards-match-desktop.md) is tracked in SIGO-319.

`⌘J` uses a `fill-regular` capsule keycap matching the board and pane attention bar.

Settled, the question and the answer key use `fg-muted` instead of the board's `fg-subtle`: on `fill-faint` that reads 4.45:1 in dark (WCAG 1.4.3).
