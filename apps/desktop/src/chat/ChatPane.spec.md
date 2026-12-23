---
board: ChatThread
component: apps/desktop/src/chat/ChatPane.tsx#ChatPane
---

# ChatPane (Native macOS NSH)

Native Desktop Chat view mounted inside the same pane as `sigo.pane` with visibility-only switching (`ChatThread.dc.html`, `ChatBlocks.dc.html`, ADR-0086, ADR-0087, `SIGO-1108`).

## Structure

- The pane or host provides the body background. In the workbench, the title row and Chat share the surface of the card (decisions 0138 and 0168).
- Centered max-width 720px reading column inside a virtualized `<List>` with zero per-row local signals.
- Body text uses `text-(--text-body-xl)` (15/24); user messages align right in `rounded-(--radius-bubble)` (`24px`) `bg-fill-regular` bubbles (queued messages at 55% opacity with `Queued` label).
- Bottom stack shares the 720px reading column: pinned `ChatTaskBoard`, `ChatBackgroundStrip`, and floating `ChatComposer` with embedded `ChatRequestCard`. When something comes next, `ChatNextStep` stands above the composer (decision 0169).

## Variants

- `normal`: folds consecutive tool calls in-place into past-tense summary rows while keeping agent prose visible.
- `detailed`: toggled via the composer bar or `Ctrl+O`; expands Thinking hairline blocks and full mono tool outputs.

## States

- `state`: question / described / longOptions / terminalOnly / notSent / answeredElsewhere / next / last / working / plan / agents / queued / result / older / newMessages / sent / loading / loadingLong / notStarted / unavailable / error
- `textSize`: 12 / 14 / 18

The board has one `state` axis. The code keeps separate values; the Props mapping says which one draws a state. `notSent`, `answeredElsewhere`, `queued` and `loadingLong` are not implemented.

A question with at most three short answers shows them as buttons with their number keys. Longer answers are rows, so no word is cut. Both are in `ChatRequestCard`.

## Props mapping

| Board         | Code                                                                                                | Notes                                                                                                                                                                                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state`       | `ConversationSnapshotVm.status`, `liveActivity`, `activePlan`, `activePermission`, `awayFromBottom` | Waiting states come from the request; `working`, `plan` and `agents` from the live activity, plan and background items; `older` from `loadingOlder`; `newMessages` from `awayFromBottom`; `next` and `last` from `resolveNextStep`, which still offers Home in the place of `last` |
| `textSize`    | None                                                                                                | Text size of Chat is not in code                                                                                                                                                                                                                                                   |
| `requestMode` | `activePermission` / `activeApproval`                                                               | Rendered inside `ChatComposer` via `ChatRequestCard`                                                                                                                                                                                                                               |
| `plan`        | `activePlan`                                                                                        | `ChatTaskBoard`, folded while a request is open                                                                                                                                                                                                                                    |
| `onTerminal`  | `ChatPaneProps.onSwitchToTerminal`                                                                  | Visibility-only switch back to `sigo.pane`                                                                                                                                                                                                                                         |
| `bare`        | Embedded inside `PaneChrome`                                                                        | Native pane surface provides the card frame                                                                                                                                                                                                                                        |
| `next`        | `resolveNextStep` and `ChatNextStep`                                                                | Above the message field: two things to say about a finished turn, else `Next: <name>`, or nothing when nobody else waits                                                                                                                                                           |

## Tokens

- `surface-card`, `surface-float`, `surface-popover`
- `fg`, `fg-muted`, `fg-subtle`, `fg-on-primary`, `accent`, `danger`, `status-done`, `fg-diff-added`, `fg-diff-removed`
- `fill-regular`, `fill-faint`, `fill-hover`, `fill-selected`, `fill-primary`
- `line`, `line-hair`, `line-well-focus`
- `radius-panel`, `radius-card`, `radius-row`, `radius-inner`, `radius-bubble`, `radius-capsule`

## Accessibility

- All status views (`loading`, `notStarted`, `unavailable`, `error`) expose `role="status"` and descriptive `accessibilityLabel`.
- Every interactive control carries `role="button"` and `accessibilityLabel`.
- Number keys answer the question or the finished turn while no field has the keyboard and the message is empty, from 600 ms after it came up. A held key counts once (decision 0173). `⇧⌘J` opens the next one that waits.
- `Ctrl+O` toggles Normal/Detailed mode with `when: "always"` while the Chat pane is active.

## Do not

- Do not unmount `sigo.pane` when switching between Terminal and Chat.
- Do not allocate signals inside virtualized `<List>` row renderers (`ChatRowView`, `ChatToolRow`, `ChatToolGroup`).
- Do not show toast popups on message Copy; swap the Copy icon to Check for 1.5s.
