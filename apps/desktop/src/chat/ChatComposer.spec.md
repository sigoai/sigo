---
board: ChatComposer
component: apps/desktop/src/chat/ChatComposer.tsx#ChatComposer
---

# ChatComposer (Native macOS NSH)

Floating 16px squircle composer anchored below the Chat reading column ([ChatComposer.dc.html](../../../../docs/design/ChatComposer.dc.html), Decision 0156, `SIGO-1108`).

## Structure

- Pinned `ChatTaskBoard` and `ChatBackgroundStrip` sit above the floating composer box inside the shared 720px column. `ChatNextStep`, when there is one, is right above the box.
- Floating `surface-float` container (`rounded-(--radius-panel) corner-squircle`) switches to `border-line-well-focus` when focused.
- Embeds `ChatRequestCard` above the input row when a permission prompt or operation approval is active.
- Input row: `+` anchored `Popover` menu, auto-growing multiline `Input` (15/24) with `@` / `/` / `$` completions, and 32px capsule `Send` / `Stop` button.
- `ChatComposerAttachments` sits above the input row: 56px thumbnails of picked or pasted images, each uploading as soon as it is attached (Decision 0090). An uploading one dims under a spinner; its remove button cancels the upload. A copied file is attached instead of its name being typed.
- While images upload, the settings row says `Uploading N images`. `Send` during an upload waits: the row then adds `It is sent when that is done.`, and the message goes once, with the image paths ahead of the text. A path never shows in the draft.
- Unframed 28px settings row beneath the box holds Model / Effort / Permissions anchored `Popover` selectors (Decision 0156, never `NSMenu`) and Normal/Detailed view toggle.
- `ChatUsageRing` ends the settings row when the agent reported its limits (Decision 0119 section 1, ADR-0053): a 14px ring filled to the window that is used the most, `danger` at 100%. The pointer or the keyboard on it opens a 260px card above: when the agent reported, then the name, bar, percentage and reset time of each window. Without a report there is no ring.
- `createChatUsage` reads the limits while Chat is visible: each minute for Claude Code and Codex, once each time Chat opens for Antigravity, never for a hidden Chat or window (ADR-0093).
- The empty field shows the agent's suggestion for the next message in place of its placeholder, in the placeholder's color (Decision 0127). `Tab` takes it into the draft with the caret at its end. In every other case `Tab` moves the focus, as `Shift+Tab` always does, and an input method keeps its own `Tab`. `Return` on the empty field still sends nothing.
- `createChatSuggestion` reads the suggestion while Chat is visible and Claude Code is free: a few times over about a minute after a turn, until the first one shows. It goes when a message is on its way, the agent works or asks, the conversation changes, or the channel reopens.

## Variants

- `idle`: empty draft with quiet `fill-faint` Send button.
- `typing` / `mention` / `command` / `skill` / `image` / `plus`: active composer input, completions, attachments, and `+` popover menu.

## States

- `agent`: claude / codex
- `state`: idle / typing / working / queue / notSent / image / imageWaiting / plus / mention / command / commandMore / commandFilter / commandLoading / commandNone / commandFailed / commandRemote / skill / skillFilter / model / effort / permissions / usage

The board draws the `/` and `$` menu of [decision 0187](../../../../docs/design/decisions/0187-chat-commands-and-skills-from-the-agent.md): groups, source labels, the terminal mark, and one line of words for loading, no match, a failed load and a Remote machine (`commandMore`, `commandFilter`, `commandLoading`, `commandNone`, `commandFailed`, `commandRemote`, `skillFilter`). The code still draws the menu of decisions 0099 and 0119 until SIGO-1305.

## Props mapping

| Board         | Code                                                               | Notes                                                                                                           |
| ------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `agent`       | `agent`                                                            | Whose settings, commands and skills are shown; Sigo keeps no list of them                                       |
| `state`       | `draft`, `plusOpen`, `attachments`, `activeTrigger`, open selector | `queue` and `notSent` have no code yet; `usage` is a ring, not words                                            |
| `bare`        | —                                                                  | Mounted in a conversation: no ground of its own                                                                 |
| `who`         | —                                                                  | The name of who gets the message; a Bot has no settings row                                                     |
| `placeholder` | placeholder, `suggestion`                                          | `Or answer in your own words` while a question waits; the agent's suggestion while there is one (Decision 0127) |
| `off`         | —                                                                  | Sending would fail now: the text stays, Send is quiet                                                           |
| `text`        | `draft`                                                            | What is written already                                                                                         |
| `textSize`    | —                                                                  | Pending: the pane font size                                                                                     |

## Tokens

- `surface-float`, `surface-popover`, `surface-card`, `surface-ground`
- `fg`, `fg-muted`, `fg-subtle`, `fg-on-primary`, `accent`, `danger`
- `fill-primary`, `fill-faint`, `fill-hover`, `fill-selected`, `fill-regular`
- `line`, `line-hair`, `line-well-focus`
- `radius-panel`, `radius-card`, `radius-row`, `radius-inner`, `radius-capsule`

## Accessibility

- `+` button, `Send`/`Stop` button, attachment remove buttons, completion items, and Model/Effort/Permissions triggers all have `role` and `accessibilityLabel`.
- The usage ring is a stop of the keyboard focus, and its label has every window (`Usage: 5-hour 34%, weekly 12%`).
- While the field shows a suggestion, its description is `Press Tab to use the suggestion`.
- Completion popovers use `role="listbox"` and `role="option"`.

## Do not

- Do not use native `NSMenu` for Model / Effort / Permissions selectors (Decision 0156 requires anchored `Popover` with descriptions and footnotes).
- Do not render selector menus inline in document flow where they compress the message list.
