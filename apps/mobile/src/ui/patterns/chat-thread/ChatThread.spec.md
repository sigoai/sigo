---
board: IOSChat
component: apps/mobile/src/ui/patterns/chat-thread/ChatThread.tsx#ChatThread
---

# ChatThread (iOS)

Mobile Chat view body for an agent terminal: bottom-anchored messages that follow the latest entry, older pages on scroll to the top, the request card, and the system composer. View switching lives in the screen header's More menu (decision [0139](../../../../../../docs/design/decisions/0139-ios-view-switch-in-more-menu.md)). Board [IOSChat](../../../../../../docs/design/IOSChat.dc.html), design decisions [0028](../../../../../../docs/design/decisions/0028-chat-shell-unchanged.md)–[0034](../../../../../../docs/design/decisions/0034-chat-ios.md). Reuses [ChatSurface](../chat/ChatSurface.tsx); its composer is [ChatThreadComposer](./ChatThreadComposer.tsx), aligned with T3Code's thread composer. Purely presentational: callers map the conversation to `entries` with `toChatEntries` from `@sigo/conversations/headless` (the same mapping as Web) and handle sending, keys, and switching views via callbacks.

## Structure

- Message list: `ScrollView`, horizontal padding 16, gap 14, 16pt body, bottom-anchored with earlier messages scrolling upward; bottom inset matches measured footer height. `entries` render by `kind`:
  - `separator`: e.g. `New conversation · 10:12` flanked by 0.5pt `line-hair` rules, 12pt `fg-subtle`.
  - `user`: right-aligned bubble on `surface-card-plain`, radius 18, max width 80%.
  - `agent`: plain unboxed prose; `{ code }` renders on `fill-key`, `accent`, 14pt monospace.
  - `markdown`: agent prose as Markdown, read with a line-based subset (`chatMarkdown.ts`); code blocks and tables scroll sideways.
  - `command`, `notice`, `compaction`: the slash command and up to 8 lines of its output, the quiet notice row (with a two-line result preview for a background subagent; hook output and blocked messages too), and the `Context compacted` divider, with the size before it when recorded, that opens to the kept summary. What shows comes from the shared `toChatEntries` (decision 0150), so a turn's text and runs stay in place as on web.
  - `subagent`: a `fill-faint` group (`ChatSubagentGroup`).
  - `tools`: height 40 rows (`ChatToolRow`, decision 0098: a spinner on the icon while running, the icon in `danger` when failed); thinking and code bodies expand inline. An entry the display layer marks `fold` is one line counting its calls (`Ran 2 commands (1 failed)`) that opens to the rows.
  - `checklist`: title plus list of done dots, monospace IDs, and labels.
- Footer, over an upward fade from the screen background: [RequestCard](../request-card/RequestCard.spec.md) (`platform=ios`, horizontal margin 12), file and command pickers, then `ChatThreadComposer`. No terminal key bar in Chat view.
- Composer: a glass pill (radius 27, `elevation-floating`) with 12pt side margins, 6pt above it, and the bottom safe area (at least 12pt) plus 6pt below it. With the keyboard up, the safe area goes behind the keyboard, leaving 6pt between the pill and the keyboard. The pill rides the keyboard frame by frame, including interactive dismissal. One line sits in a 44pt row between the 44pt attach control (or the system paste button) and Send, a 30pt circle in a 44pt target. Once the draft needs a second line, or its unwrapped width outgrows the slot, the text lifts to the pill's full width (14pt insets) and the controls stay on a 52pt toolbar row below it. Over `composerResize` the pill's top edge eases to each new height, up to four lines, after which the text scrolls. Stop (a `fill-regular` circle with a `danger` square) takes Send's place while the agent works with an empty draft. While an image uploads, a spinner takes Send's place.
- Keyboard: a tap anywhere in the message area, including a link or button, dismisses the keyboard and keeps the draft. Controls act on the same tap, and long presses still reach selectable text. On iOS, dragging across the keyboard dismisses it interactively. On iOS and Android, a drag of 16pt or more toward earlier messages dismisses the keyboard. After a send, the keyboard is dismissed and the input loses focus. On iOS the list stays lifted while the keyboard closes. On both platforms it then scrolls to the end.

## Variants

None. Desktop chat is Web [ChatThread](../../../../../web/src/ui/chat-thread.spec.md).

## States

- `platform`: ios / android
- `state`: question / longOptions / terminalOnly / notSent / answeredElsewhere / next / home / working / steps / plan / agents / queued / result / blocks / typing / mention / commands / commandsMore / commandsFilter / commandsLoading / commandsNone / commandsFailed / commandsRemote / codexCommands / codexSkills / image / attach / menu / older / loading / loadingLong / notStarted / unavailable / error / offline / largeText

The names are those of Desktop [ChatThread](../../../../../../docs/design/ChatThread.dc.html) where the state is the same. The code still has separate values; the Props mapping says which one draws a state. What follows describes today's code.

`requestMode` forwards to `RequestCard`: `options` when `request.options` is provided, otherwise `terminal`; omitting `request` hides the request card.

The other axes are the desktop Chat states at phone size (decision [0094](../../../../../../docs/design/decisions/0094-ios-chat-states.md)). The board draws the request card only on the plain turn, so each state shows what it changes:

- Status follows decision [0091](../../../../../../docs/design/decisions/0091-chat-view-states.md): skeleton while loading; a centered notice (52px icon, 17px title, 15px body, 44px capsule buttons) for not started, unavailable and error. `Open terminal` switches to the Terminal segment.
- Scenes:
  - Tools: command output expands inline in a `fill-faint` box (mono 12 / 17, scrolls sideways, underlined `Show all N lines`). Edit rows show `+N −N` and open the file's diff in Changes instead of expanding.
  - Subagents: groups on `fill-faint` at 15px with 13px meta lines. The background finish notice previews the result in two lines.
  - Blocks: chat-size headings at 17px, code blocks and tables that scroll sideways, file chips and pasted images in the user message, and the `Context compacted` divider.
- Composer:
  - Short: the focused single-line draft stays between the attach control and Send.
  - Typing: the text lifts above a toolbar row (attach left, Send right) inside the same 27px-radius pill, the system keyboard up, and a waiting request folded to one `Waiting for reply` line.
  - Mention: an `@` suggestion list above the composer, with 44px rows and matching text in underlined semibold. Tapping a row inserts it using the native text field.
  - Image: 64px thumbnails inside the composer, each with a remove button. Pending thumbnails show a progress indicator. Send becomes available after the uploads finish.
  - Attachment menu: the native iOS action sheet offers `Photo Library` and `Paste Image`.
- Background work (decision [0136](../../../../../../docs/design/decisions/0136-chat-background-strip.md)): a flat strip above the composer with one row per item. Three or more running items collapse, and the keyboard hides the strip while keeping work tracked.
- Loading older messages shows a glass pill under the header. `Jump to latest`, a 44pt glass circle with a chevron, floats 52pt above the footer's top edge, centered.

## Props mapping

| Board      | Code                                                                    | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform` | the device                                                              | One component. Android has its own bar, menu and keyboard, 48dp targets, Roboto and `sigo-android.css` values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `state`    | `status`, `request`, `entries`, `searchFiles`, `attach`, `loadingOlder` | `request` for the waiting states; `status` with `statusDetail` and `onRetry` for loading, notStarted, unavailable and error; `entries` for working, plan, agents, steps, blocks and result; `searchFiles` and `onAttach` for mention, image and attach; `loadingOlder` with `onLoadOlder` for older; `menu` is the screen's, not this component's; `next`, `home`, `queued`, `notSent`, `answeredElsewhere`, `loadingLong` and `offline` have no code yet; the `/` and `$` menu of decision 0187 (`commands` with its groups and source labels, `commandsMore`, `commandsFilter`, `commandsLoading`, `commandsNone`, `commandsFailed`, `commandsRemote`, `codexCommands`, `codexSkills`) has no code until SIGO-1304 and SIGO-1306, and `commands` still draws the picker of decision 0109; `largeText` follows the system text size |

Code also accepts `entries`, `request`, `onSend` (resolves false when the message did not go out; the text comes back), optional `draft` with `onDraftChange` (when omitted, the composer manages draft text locally; the screen keeps it per pane on the device as `sigo.chat-draft.v1.*`), `onKey`, `onTerminal` (`Open terminal`), `onInbox` (`N more`), optional `onAttach` (a plain `+` button), `attach` (a native control in that slot, such as the system paste button, given `track` for its upload), `onStop` (the agent works: with a blank draft the composer's Stop circle takes Send's place, labelled `Stopping` until it resolves, decision 0108), `searchFiles` (files for `@`; a picked file goes in as `@path`, a folder lists what is inside), `listCommands` (the agent's commands for `/` at the start of the draft, in the `@` picker's shell, at most 6: a tap puts `/name ` in the draft, one that opens a dialog sends and switches to the terminal), and `agentName` for the placeholder.

## Tokens

- `surface-glass`: `Loading earlier messages` pill glass fallback on iOS < 26 via `GlassBackdrop`
- `line-glass`: pill hairline border
- `surface-card-plain`: user message bubble
- `fill-key`: inline code fill and pressed tool row fill
- `line-hair`: session separator line
- `fg`: body text
- `fg-muted`: tool icons, checklist text
- `fg-subtle`: separator label and tool summaries
- `accent`: inline code text
- `status-done`: completion dots, finish notice check
- `status-active`: running tool, subagent and strip dots
- `status-attention`: folded request dot
- `danger`: failed command dot, `Exit 1`, error notice icon
- `fill-faint`: code boxes, subagent groups, skeleton bars, notice icon disc
- `fill-strong`: file chips and image thumbnails
- `fill-primary`: `Try again`
- `fg-diff-added`: edit row added count
- `fg-diff-removed`: edit row removed count
- `syntax-keyword`: code block keywords
- `syntax-string`: code block strings
- `surface-float`: image remove button
- `surface-grouped`: keyboard backdrop (drawn for scale)
- `font-mono`: inline code, commands, IDs

## Accessibility

- The native More menu announces the selected view in its single-selection group.
- Session separator announces `New conversation`.
- Tool rows are `button` elements exposing `accessibilityState.expanded`, combining summary and `Done` in their accessible label.
- Input uses its placeholder as accessibility label; Send button announces `Send`.
- Edit rows are links that announce the counts and `Open in Changes`.
- The running strip is a labelled `Running` region; its header exposes `expanded`, and each agent row announces type, elapsed time, tokens and tools.
- The folded request announces `Waiting for reply` with the question; the `@` list is a `listbox` of file options.
- Image thumbnails announce their upload progress; each remove button names its image.
- Loading and loading-older states are `status` regions.

## Do not

- Do not show the terminal key bar in Chat view; use the system input (decision 0034).
- Do not animate character-by-character typing (decision 0033).
- Do not read transcript records or call `terminal.send` inside this component.
- Do not write literal color values.

## Native presentation

The page header and More menu belong to the terminal screen shell. The system action sheet, photo picker and keyboard keep their native layout and accessibility. When a Chat bridge history contains an image reference without its bytes, the message shows an image placeholder.
