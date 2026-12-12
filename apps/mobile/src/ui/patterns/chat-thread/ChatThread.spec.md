---
board: IOSChat
component: apps/mobile/src/ui/patterns/chat-thread/ChatThread.tsx#ChatThread
---

# ChatThread (iOS)

Mobile Chat view body for an agent terminal: bottom-anchored messages that follow the latest entry, older pages on scroll to the top, the request card, and the system composer. View switching lives in the screen header's title menu (decision [0095](../../../../../../docs/design/decisions/0095-ios-view-switch-in-title-menu.md), `terminalPageHeader` title view). Board [IOSChat](../../../../../../docs/design/IOSChat.dc.html), design decisions [0028](../../../../../../docs/design/decisions/0028-chat-shell-unchanged.md)–[0034](../../../../../../docs/design/decisions/0034-chat-ios.md). Reuses [ChatSurface](../chat/ChatSurface.tsx) and [ChatComposer](../chat-composer/ChatComposer.tsx). Purely presentational: callers map the conversation to `entries` with `toChatEntries` from `@sigo/conversations/headless` (the same mapping as Web) and handle sending, keys, and switching views via callbacks.

## Structure

- Message list: `ScrollView`, horizontal padding 16, gap 14, 16pt body, bottom-anchored with earlier messages scrolling upward; bottom inset matches measured footer height. `entries` render by `kind`:
  - `separator`: e.g. `New conversation · 10:12` flanked by 0.5pt `line-hair` rules, 12pt `fg-subtle`.
  - `user`: right-aligned bubble on `surface-card-plain`, radius 18, max width 80%.
  - `agent`: plain unboxed prose; `{ code }` renders on `fill-key`, `accent`, 14pt monospace.
  - `markdown`: agent prose as Markdown, read with a line-based subset (`chatMarkdown.ts`); code blocks and tables scroll sideways.
  - `command`, `notice`, `compaction`, `work`: the slash command and its first output line, the quiet notice row (with a two-line result preview for a background subagent), the `Context compacted` divider that opens to the kept summary, and the folded `Worked for …` line.
  - `subagent`: a `fill-faint` group (`ChatSubagentGroup`).
  - `tools`: height 40 rows (`ChatToolRow`, decision 0098: a spinner on the icon while running, the icon in `danger` when failed); thinking and code bodies expand inline.
  - `checklist`: title plus list of done dots, monospace IDs, and labels.
- Footer: [RequestCard](../request-card/RequestCard.spec.md) (`platform=ios`, horizontal margin 12) above `ChatComposer` (floating with upward fade and bottom safe area): optional attach-image/paste button, system input (`Message claude`), and send button. No terminal key bar in Chat view.

## Variants

None. Desktop chat is Web [ChatThread](../../../../../web/src/ui/chat-thread.spec.md).

## States

- `requestMode`: options / terminal
- `status`: open / loading / notStarted / unavailable / error
- `scene`: turn / tools / subagents / blocks
- `composer`: idle / typing / mention / image
- `activity`: none / agents / collapsed
- `loadingOlder`: true / false
- `jumpToLatest`: true / false
- `viewMenu`: true / false

`requestMode` forwards to `RequestCard`: `options` when `request.options` is provided, otherwise `terminal`; omitting `request` hides the request card.

The other axes are the desktop Chat states at phone size (decision [0094](../../../../../../docs/design/decisions/0094-ios-chat-states.md)). The board draws the request card only on the plain turn, so each state shows what it changes:

- Status follows decision [0091](../../../../../../docs/design/decisions/0091-chat-view-states.md): skeleton while loading; a centered notice (52px icon, 17px title, 15px body, 44px capsule buttons) for not started, unavailable and error. `Open in terminal` switches to the Terminal segment.
- Scenes:
  - Tools: command output expands inline in a `fill-faint` box (mono 12 / 17, scrolls sideways, `Show all N lines`). Edit rows show `+N −N` and open the file's diff in Changes instead of expanding.
  - Subagents: groups on `fill-faint` at 15px with 13px meta lines. The background finish notice previews the result in two lines.
  - Blocks: chat-size headings at 17px, code blocks and tables that scroll sideways, file chips and pasted images in the user message, and the `Context compacted` divider.
- Composer:
  - Typing: the capsule grows into a 22px-radius box with the buttons on the last line, the system keyboard up, and a waiting request folded to one `Waiting for reply` line.
  - Mention: an `@` suggestion list above the composer, with 44px rows and the first row on `fill-selected`. Tapping a row inserts it.
  - Image: 64px thumbnails inside the composer, each with a remove button. One shows an upload ring, and a caption says Send waits for the upload.
- Running strip (decision [0093](../../../../../../docs/design/decisions/0093-chat-running-strip.md)): a glass card above the composer. Agent rows wrap to two lines: type and task, then `elapsed · tokens · tools`.
- Loading older messages shows a glass pill under the header. `3 new messages` floats above the composer.

## Props mapping

| Board          | Code                    | Notes                                                                                                                                     |
| -------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `requestMode`  | `request.options`       | Present selects `options`; omitted selects `terminal`; omitting `request` hides card                                                      |
| `status`       | `status`                | `statusDetail` replaces the notice text; `onRetry` shows `Try again` on `error`                                                           |
| `scene`        | `entries`               | Board content sets; gallery fixtures `CHAT_THREAD_TOOLS`, `CHAT_THREAD_SUBAGENTS`, `CHAT_THREAD_BLOCKS`                                   |
| `composer`     | `searchFiles`, `attach` | `@` suggestions above the composer from `searchFiles`; images through the native control `attach` renders, Send waiting while they upload |
| `activity`     | —                       | Not implemented yet: running strip above the composer                                                                                     |
| `loadingOlder` | `loadingOlder`          | `onLoadOlder` is called when the reader scrolls near the top                                                                              |
| `jumpToLatest` | —                       | Not implemented yet: `3 new messages` pill when scrolled up                                                                               |
| `viewMenu`     | —                       | Screen shell, not this component: the title opens a menu of `Terminal` / `Chat` / `Changes` (decision 0095)                               |

Code also accepts `entries`, `request`, `onSend` (resolves false when the message did not go out; the text comes back), optional `draft` with `onDraftChange` (when omitted, the composer manages draft text locally), `onKey`, `onTerminal` (`Open in terminal` and `Handle in terminal`), `onInbox` (`N more`), optional `onAttach` (a plain `+` button), `attach` (a native control in that slot, such as the system paste button, given `track` for its upload), `onAttachRefused` (the agent takes no images: the `+` is greyed out and tapping it explains why, decision 0107), `onStop` (the agent works: with a blank draft the composer's Stop circle takes Send's place, labelled `Stopping` until it resolves, decision 0108), `searchFiles` (files for `@`; a picked file goes in as `@path`, a folder lists what is inside), `listCommands` (the agent's commands for `/` at the start of the draft, in the `@` picker's shell, at most 6: a tap puts `/name ` in the draft, one that opens a dialog sends and switches to the terminal), `settings` with `onSetting` (a Chat bridge's agent settings as a sideways row of pull-down menus above the composer, decision 0109), and `agentName` for the placeholder.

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

- Segmented control has `tablist` role (`View`), two `tab` items with `Chat` marked `selected`.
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

## Deviations

Recorded under `IOSChat` in the manifest: the screen header (Back, title, pane dots, pane map, More) belongs to the screen shell so this component starts at the segmented control. The board has since removed that control and switches views from the title menu, but the component still renders it; the composer reuses `ChatComposer`, omitting the board's dictation button (handled by OS keyboard), using opaque `surface-float` rather than glass, and disabling Send on empty drafts (SIGO-142).
