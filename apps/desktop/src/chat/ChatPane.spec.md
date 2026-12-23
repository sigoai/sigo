---
board: ChatThread
component: apps/desktop/src/chat/ChatPane.tsx#ChatPane
---

# ChatPane (Native macOS NSH)

Native Desktop Chat view mounted inside the same pane as `sigo.pane` with visibility-only switching (`ChatThread.dc.html`, `ChatBlocks.dc.html`, ADR-0086, ADR-0087, `SIGO-1108`).

## Structure

- The pane or host provides the body background. In the workbench, the title bar and Chat share the pane's focused, unfocused, or solo surface (decision 0138).
- Centered max-width 720px reading column inside a virtualized `<List>` with zero per-row local signals.
- Body text uses `text-(--text-body-xl)` (15/24); user messages align right in `rounded-(--radius-bubble)` (`24px`) `bg-fill-regular` bubbles (queued messages at 55% opacity with `Queued` label).
- Bottom stack shares the 720px reading column: pinned `ChatTaskBoard`, `ChatBackgroundStrip`, and floating `ChatComposer` with embedded `ChatRequestCard`.
- `ChatNotice` sits right above the composer box and says why an action (Stop, send, answer, setting) did not happen. It stays until the user dismisses it or a later action works; an unsent terminal draft keeps its own `Replace and send` prompt. An image that fails to upload after Send calls the message off and says so here; one that fails before Send only leaves the composer, with a toast.
- A user bubble shows the image paths a message starts with as `Image N` labels (`sent-images.ts`).

## Variants

- `normal`: folds consecutive tool calls in-place into past-tense summary rows while keeping agent prose visible.
- `detailed`: toggled via the composer bar or `Ctrl+O`; expands Thinking hairline blocks and full mono tool outputs.

## States

- `requestMode`: options / question / terminal
- `status`: open / sent / loading / notStarted / unavailable / error
- `loadingOlder`: true / false
- `jumpToLatest`: true / false
- `activity`: none / agents / collapsed
- `plan`: none / open / folded / done
- `next`: none / next / home
- `notice`: none / stop / send / answer / setting

## Props mapping

| Board          | Code                                                         | Notes                                                                      |
| -------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `requestMode`  | `ConversationSnapshotVm.activePermission` / `activeApproval` | Rendered inside `ChatComposer` via `ChatRequestCard`                       |
| `status`       | `ConversationSnapshotVm.status`                              | Drives `ChatStatusNotice` vs virtualized `<List>`                          |
| `loadingOlder` | `ConversationSnapshotVm.loadingOlder`                        | Renders top `<List>` status header                                         |
| `jumpToLatest` | `awayFromBottom` / `initialJumpToLatest`                     | Centered floating capsule pill over list bottom                            |
| `activity`     | `ConversationSnapshotVm.liveActivity` / `backgroundItems`    | Drives `ChatLiveActivityRow` and `ChatBackgroundStrip`                     |
| `plan`         | `ConversationSnapshotVm.activePlan`                          | Drives `ChatTaskBoard` (auto-folds on open request)                        |
| `notice`       | `ChatActions.notice` (`chat-actions.ts`) / `initialNotice`   | `ChatNotice`; copy and typed reason come from `sigo-conversation-client`   |
| `onTerminal`   | `ChatPaneProps.onSwitchToTerminal`                           | Visibility-only switch back to `sigo.pane`                                 |
| `bare`         | Embedded inside `TerminalPaneView`                           | Native pane surface provides the card frame                                |
| `next`         | None yet (Decision 0169)                                     | What comes next, above the message field: `Next: <name>` or `Back to Home` |

## Tokens

- `surface-card`, `surface-float`, `surface-popover`
- `fg`, `fg-muted`, `fg-subtle`, `fg-on-primary`, `accent`, `danger`, `status-done`, `fg-diff-added`, `fg-diff-removed`
- `fill-regular`, `fill-faint`, `fill-hover`, `fill-selected`, `fill-primary`
- `line`, `line-hair`, `line-well-focus`
- `radius-panel`, `radius-card`, `radius-row`, `radius-inner`, `radius-bubble`, `radius-capsule`

## Accessibility

- All status views (`loading`, `notStarted`, `unavailable`, `error`) expose `role="status"` and descriptive `accessibilityLabel`.
- `ChatNotice` has `role="alert"` and its message as `accessibilityLabel`.
- Every interactive control carries `role="button"` and `accessibilityLabel`.
- `Ctrl+O` toggles Normal/Detailed mode with `when: "always"` while the Chat pane is active.

## Do not

- Do not unmount `sigo.pane` when switching between Terminal and Chat.
- Do not allocate signals inside virtualized `<List>` row renderers (`ChatRowView`, `ChatToolRow`, `ChatToolGroup`).
- Do not report a failed Chat action with a toast: it leaves by itself while the agent may still be working.
- Do not show toast popups on message Copy; swap the Copy icon to Check for 1.5s.
