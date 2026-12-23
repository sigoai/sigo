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
- `ChatNotice` sits right above the composer box and says in one bold sentence that an action (Stop, send, answer, setting) did not happen, and in one line why or what to do, with `Open terminal` and `Dismiss` (rule M7: no icon, tint or border). It stays until the user dismisses it or a later action works; an unsent terminal draft keeps its own `Replace and send` prompt. An image that fails to upload after Send calls the message off and says so here; one that fails before Send only leaves the composer, with a toast.
- A user bubble shows the image paths a message starts with as `Picture N` labels (`sent-images.ts`).

## Variants

- `normal`: folds consecutive tool calls in-place into past-tense summary rows while keeping agent prose visible.
- `detailed`: toggled via the composer bar or `Ctrl+O`; expands Thinking hairline blocks and full mono tool outputs.

## States

- `state`: question / described / longOptions / terminalOnly / notSent / answeredElsewhere / next / home / working / plan / agents / queued / result / older / newMessages / sent / loading / loadingLong / notStarted / unavailable / error / stopFailed / sendFailed / answerFailed / settingFailed
- `textSize`: 12 / 14 / 18

The board has one `state` axis. The code keeps separate values; the Props mapping says which one draws a state. `notSent`, `answeredElsewhere`, `queued` and `loadingLong` are not implemented.

A question with at most three short answers shows them as buttons with their number keys. Longer answers are rows, so no word is cut. Both are in `ChatRequestCard`.

## Props mapping

| Board         | Code                                                                                                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state`       | `ConversationSnapshotVm.status`, `liveActivity`, `activePlan`, `activePermission`, `awayFromBottom` | Waiting states come from the request; `working`, `plan` and `agents` from the live activity, plan and background items; `older` from `loadingOlder`; `newMessages` from `awayFromBottom`; `next` and `home` from `resolveNextStep`; `stopFailed`, `sendFailed`, `answerFailed` and `settingFailed` from `ChatOutbox.notice` (`chat-actions.ts`) / `initialNotice`, drawn by `ChatNotice` with copy and a typed reason from `sigo-conversation-client` |
| `textSize`    | None                                                                                                | Text size of Chat is not in code                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `requestMode` | `activePermission` / `activeApproval`                                                               | Rendered inside `ChatComposer` via `ChatRequestCard`                                                                                                                                                                                                                                                                                                                                                                                                  |
| `plan`        | `activePlan`                                                                                        | `ChatTaskBoard`, folded while a request is open                                                                                                                                                                                                                                                                                                                                                                                                       |
| `onTerminal`  | `ChatPaneProps.onSwitchToTerminal`                                                                  | Visibility-only switch back to `sigo.pane`                                                                                                                                                                                                                                                                                                                                                                                                            |
| `bare`        | Embedded inside `PaneChrome`                                                                        | Native pane surface provides the card frame                                                                                                                                                                                                                                                                                                                                                                                                           |
| `next`        | `resolveNextStep` and `ChatNextStep`                                                                | Above the message field: two things to say about a finished turn, else `Next: <name>` or `Back to Home`                                                                                                                                                                                                                                                                                                                                               |

## Tokens

- `surface-card`, `surface-float`, `surface-popover`
- `fg`, `fg-muted`, `fg-subtle`, `fg-on-primary`, `accent`, `danger`, `status-done`, `fg-diff-added`, `fg-diff-removed`
- `fill-regular`, `fill-faint`, `fill-hover`, `fill-selected`, `fill-primary`
- `line`, `line-hair`, `line-well-focus`
- `radius-panel`, `radius-card`, `radius-row`, `radius-inner`, `radius-bubble`, `radius-capsule`

## Accessibility

- All status views (`loading`, `notStarted`, `unavailable`, `error`) expose `role="status"` and descriptive `accessibilityLabel`.
- `ChatNotice` has `role="alert"` and its two sentences as `accessibilityLabel`.
- Every interactive control carries `role="button"` and `accessibilityLabel`.
- Number keys answer the question or the finished turn while no field has the keyboard and the message is empty, from 600 ms after it came up. A held key counts once (decision 0173). `⇧⌘J` opens the next one that waits.
- `Ctrl+O` toggles Normal/Detailed mode with `when: "always"` while the Chat pane is active.

## Do not

- Do not unmount `sigo.pane` when switching between Terminal and Chat.
- Do not allocate signals inside virtualized `<List>` row renderers (`ChatRowView`, `ChatToolRow`, `ChatToolGroup`).
- Do not report a failed Chat action with a toast: it leaves by itself while the agent may still be working.
- Do not show toast popups on message Copy; swap the Copy icon to Check for 1.5s.
