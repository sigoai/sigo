---
board: ChatThread
component: apps/web/src/ui/chat-thread.tsx#ChatThread
---

# ChatThread (Desktop)

Body of a pane card switched to the `Chat` view: conversation messages, collapsible tool-call rows, request card, and composer, in one centred column at most 720 wide with its gutters (decision 0096; the list still scrolls the full pane width). Board [ChatThread](../../../../docs/design/ChatThread.dc.html), mounted `bare` inside [PaneCard](./pane-card.spec.md) via the `chat` slot; design decisions [0028](../../../../docs/design/decisions/0028-chat-shell-unchanged.md)–[0033](../../../../docs/design/decisions/0033-chat-generating.md). Purely presentational: callers map transcript records (ADR-0012) to `entries` and handle sending, keys, and switching back to Terminal via callbacks.

## Structure

- Root: vertical flex filling its parent; adds `surface-card` fill when not `bare`.
- Message list: scrollable, padding 20 / 20 / 16, messages aligned to the bottom while remaining scrollable to the top, gap 20, body 15 / 24 (`body-xl`, shared with the Bot chat so the two read the same). Its scrollbar matches the terminal's: an 8px `var(--fill-scrollbar)` thumb on a `var(--fill-faint)` track, 4px from the right edge and the ends, shown while the pointer is over the list and in `var(--fill-scrollbar-hover)` while scrolled back from the latest; the gutter is kept on both sides so the column stays centred. `entries` render by `kind`:
  - `separator`: session divider (`role="separator"`, `line-hair` lines on both sides, e.g. `New conversation · 10:12`).
  - `user`: right-aligned bubble on `fill-regular`, padding 10 / 16, radius 24 (`radius-bubble`, capsule on a single line), max width 78%. Its attachments follow ChatBlocks `attachments` (decision [0089](../../../../docs/design/decisions/0089-chat-message-blocks.md)): the images Chat sent (the quoted paths a message starts with) sit above the bubble as 152 x 96 thumbnails on `surface-ground` with a 0.5px `line-hair` ring, drawn by `renderImage` over an image icon; `@path` file references become chips in the bubble: 20px, `radius-inner`, `fill-strong`, a file icon and the file's name in 12px mono, the whole path on hover. With `onOpenFile` both open in the file peek; a queued message opens nothing.
  - `agent`: plain unboxed prose; `{ code }` spans use `fill-regular`, `radius-inner`, padding 1 / 6, `accent`, 13px monospace (the Markdown `chat` variant's inline code matches).
  - `markdown`: agent prose as Markdown source, drawn by `renderMarkdown` (plain text when it is omitted). The Chat view passes the shared Markdown renderer's `chat` variant, styled per [ChatBlocks](../../../../docs/design-system/components/ChatBlocks.spec.md) `markdown`.
  - `work`: a finished turn's steps before its answer (decision [0102](../../../../docs/design/decisions/0102-chat-finished-turns-fold-their-work.md)), folded into one left-aligned 24px `button` with `aria-expanded`: the label (`Worked for 4m 12s`, 13 / 18 `fg-subtle`, no fill or padding), a 9px chevron, and a `line-hair` rule to the right. Open, the steps follow in a `group` labelled with the same text, behind a `line-hair` rule on the left. The Chat view folds a turn once the agent is neither working nor waiting on a request, and marks the messages after its last step as its `answer`.
  - `notice`: a quiet 28px `role="note"` row (ChatBlocks `notices` / `background`): a 13px icon for how it ended (`status-done` check, `danger` triangle, `fg-subtle` stop), the text in `fg` (in `fg-subtle` when stopped), and the time in 12px `fg-subtle`. The Chat view maps Claude's background task notifications and interruptions (`Interrupted`) to it. A `done` notice (a background task completed) draws nothing (decision [0136](../../../../docs/design/decisions/0136-chat-background-strip.md)).
  - `command`: the same row for a slash or `!` command the user ran: a slash (or terminal) icon, the command as typed in monospace `fg`, then `·` and the first line it printed in `fg-subtle`, and the time.
  - Message actions (decision [0102](../../../../docs/design/decisions/0102-chat-finished-turns-fold-their-work.md)): `user` entries and `markdown` entries marked `answer` carry a 28px row under them, shown on hover or focus: `time` (`HH:MM`, 12px `fg-subtle`) and `Copy message` when `onCopy` is given; once `onCopy` reports success its icon is a check (`Copied`) for 1.5s and the row stays shown (decision 0146). Right-aligned, time first, under the bubble; left-aligned, Copy first, under agent prose. The row keeps its height while hidden, so the list does not move under the pointer.
  - `compaction`: context boundary (decision [0089](../../../../docs/design/decisions/0089-chat-message-blocks.md)) styled like `separator`: `Context compacted · time` and a 9px chevron in a `button` with `aria-expanded`, collapsed by default. Expanded, a `section` labelled `Summary kept after compaction` shows the summary through `renderMarkdown` on `fill-faint`, `radius-row`, padding 8 / 12, 12 / 18 `fg-muted`, 8px below the boundary.
  - `tools`: consecutive tool calls and thinking. Two or more fold into one [ChatToolGroup](./chat-tool-group.spec.md) line that opens to them (decision [0101](../../../../docs/design/decisions/0101-chat-tool-calls-fold-into-groups.md)); a lone call, and each call in an open group, is a [ChatToolRow](./chat-tool-row.tsx) row (board [ChatToolRow](../../../../docs/design/ChatToolRow.dc.html), decision [0088](../../../../docs/design/decisions/0088-chat-tool-row-states.md)), 2px apart. A row is 28px (`radius-row`): chevron, kind icon (command / file / edit / search / thinking / other), name (monospace for commands, at most half the row), truncated `fg-subtle` summary, and `+N −M` on edits. Status sits on the kind icon (decision 0098): a `status-active` spinner replaces it while running, it turns `danger` when the tool failed, and it stays `fg-muted` when done or interrupted; there is no mark at the end of the row. An open row keeps `fill-hover` and indents its body 26px under the icon: thinking as `fg-muted` prose with a hairline on the left; every other kind as one `fill-faint` code surface (12/18 mono, numbered lines, diff sign column and `fill-diff-added` / `fill-diff-removed` tints) with a caption footer (lead in `danger` when failed). Bodies show 12 lines, then `Show all N lines`; file and edit footers instead offer `Open file` / `Open diff` when `onOpenFile` is given, which the Chat view routes to the file peek through the terminal's file-link resolution. A row with nothing to open is not a button. `renderToolLines` colours file excerpts (the Chat view uses the shared highlighter).
  - `subagent`: a subagent the agent started (decision [0089](../../../../docs/design/decisions/0089-chat-message-blocks.md)) is a group on `fill-faint` with its type, task, tools, time and status, its latest action while it runs, and its nested tools and result when opened. A background subagent is one 28px tool row instead (decision [0136](../../../../docs/design/decisions/0136-chat-background-strip.md)): the subagent mark, `Started in background` in `fg-muted`, `<type> · <task>` in `fg-subtle`, and a `status-active` dot while it runs; it opens to the same tools and result. Its progress is in the background strip. Background commands and monitors keep their tool rows (decision [0121](../../../../docs/design/decisions/0121-chat-background-work-runs-until-its-notice.md)).
  - `checklist`: heading plus list of done dot, 64px monospace ID, and label.
- Background strip: [ChatBackgroundStrip](./chat-background-strip.spec.md) in the bottom stack, under the task board and above the composer, flat like the board (decision [0136](../../../../docs/design/decisions/0136-chat-background-strip.md)). One row per background subagent, command and monitor of the conversation that runs, or that the thread saw run and has ended since: a finished or stopped row leaves after a few seconds, a failed row stays until dismissed. It reads every entry, folded turns included, so it lasts across turns until the work ends; three or more running items fold to `N running in the background`.
- Request card: pinned above the composer when `request` is provided, horizontal margin 12; see [RequestCard](./request-card.spec.md) (`platform=desk`). It rises in and leaves with the standard presence motion; a settled request (`request.settled`) shows who answered before the caller drops it (decision [0092](../../../../docs/design/decisions/0092-request-card-answered-elsewhere.md)). The Chat view answers through Quick reply ([ADR-0007](../../../../docs/adr/0007-agent-status-inbox.md)), which checks the request is still current before sending, and omits the pane's reply bar while the card shows.
- Composer: margin 10 / 12 / 6, a one-row floating box (decision [0119](../../../../docs/design/decisions/0119-chat-composer-row-menus-live-row-and-edit-diffs.md)) and an unframed 28px row under it, 6px apart. The box: `radius-panel`, `surface-float` + `elevation-composer` (a hairline ring and a soft wide shadow, no outline), padding 8; `elevation-composer-focus` while its field has focus (decision [0146](../../../../docs/design/decisions/0146-chat-quality-pass-light-composer-and-copy-check.md)). Its row (`align-items: flex-end`, gap 4) holds a 28px ghost `+` (`Add image or file`), the auto-growing textarea in a label padded 4 (`Message <agent>`, the agent's product name, decision 0116; 15 / 24 `body-xl`, up to eight lines, then it scrolls) and a 32px circular Send; `+` and Send stay on the last line. Send is `fill-faint` with an `fg-subtle` arrow and disabled while the draft is blank, `fill-primary` with a `fg-on-primary` arrow once there is text. Pasted images and an open request sit inside the box above the row. While the agent works (`composer.onStop`) and the draft is blank, the slot is Stop instead: `fill-primary` with a filled square, a spinner labelled `Stopping` until the caller resolves (decision 0108). The row under the box: on the left, `composer.settings`, one selector per setting the agent supplies (a Chat bridge reports them, decision 0109; Host daemon reads Claude Code's Model and Effort and Codex's Model, Effort and Permissions from what each agent keeps, decision 0114), in a group named `<agent> settings`: caption text in `fg-muted` with the current choice (or its `label`, such as `Opus 5.5`) and a chevron, at most 160px, opening upward a 320px radio menu titled with the setting's name, each choice's description under its name, a `danger` choice last after a rule with its name in `danger`, then `more` (`More models in terminal`, which runs the agent's own command in the terminal) and the setting's `note`; a selector waits while `onSetting` is pending. While the agent works a menu still takes a choice and adds `Switches when <agent> is idle` above its note, without `More models`; the pane shows the choice at once and applies it once the agent is idle (decision [0120](../../../../docs/design/decisions/0120-chat-working-text-only-and-settings-after-the-turn.md)). Status text such as uploads sits right-aligned before the ring. On the right, `composer.usage`: a 14px ring (`line` track, `fg-muted` arc filled to the window that is furthest used, `danger` at 100%) named `Usage: 5-hour 34%, weekly 12%`; hovering or focusing it opens a 260px `surface-popover` card above it with `Usage` and `Updated …`, then each window's name, percentage, 4px bar and reset time. In the `/` menu a command's input hint follows its name in `fg-subtle`, and `⏎` completes such a command instead of running it. Send's tooltip carries the keys. `⏎` sends, `⇧⏎` inserts a newline, IME composition `Enter` only commits composition, and blank drafts do not send. The composer lives in [chat-composer.tsx](./chat-composer.tsx); its box, `+`, field and Send classes are shared with the Bot chat's [MessageComposer](./message-composer.spec.md) (`lib/composer-look.ts`).
- `@` file picker (decision 0090), when `searchFiles` is given: `@` at the start or after a space, followed by at least one character, opens a 380-wide `surface-popover` list above the box (`elevation-overlay`, `radius-card`) with up to eight 32px rows: file icon, monospace name with the matched part in `fg` medium, folder right-aligned in `fg-subtle`; the first row is selected (`fill-selected`), and a hairline footer says `↑↓ Select · ⏎ Insert · esc Close`. `↑↓` move, `⏎` or `Tab` insert the file as `@path ` text, `esc` closes and keeps the text, and the same mention stays closed while typing on. The textarea keeps its textbox role and points at the list with `aria-controls` / `aria-activedescendant`. The Chat view searches the terminal's root over the Files channel and writes paths relative to the agent's folder when the file is inside it.

## Variants

None. The iOS chat view is `IOSChat`, implemented by mobile [ChatThread](../../../mobile/src/ui/patterns/chat-thread/ChatThread.spec.md).

## States

- `requestMode`: options / terminal
- `status`: open / sent / loading / notStarted / unavailable / error
- `loadingOlder`: true / false
- `jumpToLatest`: true / false
- `activity`: none / agents / collapsed
- `plan`: none / open / folded / done

`requestMode` forwards to the request card: `options` when `request.options` is provided, otherwise `terminal`. Omitting `request` hides the request card.

`status` replaces the message list (decision [0091](../../../../docs/design/decisions/0091-chat-view-states.md)):

- Loading (`loading`) shows a bottom-aligned `fill-faint` skeleton (bubbles, text bars, tool bars), `aria-busy`. The composer stays.
- Not started (`notStarted`) shows one unframed block at the bottom of the reading column (decision [0119](../../../../docs/design/decisions/0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §5), gap 12, 8px above the composer: the agent's own brand mark at 28px ([AgentMark](./agent-mark.tsx) for `agent`, no tile), `What should we work on?` (18 / 26 semibold), `<agentName> in this terminal · <where>` (13 / 20 `fg-subtle`, `where` in 12px mono), then one pill per menu the composer opens: `/ Commands and skills` with `composer.listCommands`, `@ Files and folders` with `composer.searchFiles`. A pill is 30px, `radius-capsule`, a 1px inset `line` ring, 13px `fg-muted`, its key in a 20px round `fill-regular` chip in mono `fg`; pressing it puts `/` at the start of the draft (or `@` at the caret) and focuses the field, so that menu opens. The composer stays, because sending starts the conversation.
- Sent (`sent`): the first message of a new conversation shows the moment it is sent, as a plain bubble with the live row under it (`Thinking`, `0s`), before the transcript records it; the notice leaves without animating (decision [0119](../../../../docs/design/decisions/0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §7).
- Unavailable (`unavailable`) and failed (`error`) show a centred message with the reason and `Open in terminal`; `error` adds `Try again`. No request card or composer.

`activity` makes the stream's last row the live row (decisions [0117](../../../../docs/design/decisions/0117-chat-task-board-and-status-line.md), [0119](../../../../docs/design/decisions/0119-chat-composer-row-menus-live-row-and-edit-diffs.md), [0120](../../../../docs/design/decisions/0120-chat-working-text-only-and-settings-after-the-turn.md)), 28px at 12px, and the turn in flight shows only its text: its tool calls and subagent groups, after the turn's last user message, wait behind the row:

- The 16px small Sigo mark in `accent`: a bright stretch runs along the S once every 1.6s, the ring stays at 35%; the still frame shows under reduced motion and while the window rests.
- What the agent does now in `fg-muted` with a shimmer, cut short with an ellipsis, as the Claude app words it: the latest tool call in flight in the current round (a command's own description, else `Reading request-card.tsx`, `Editing …`, `Searching for "…"`, or a subagent's task); with none, `Thinking`. The task in progress stays on the task board.
- Then the time since the user's last message (a message sent mid-turn included, or since the agent started working if later) in `fg-subtle` with tabular figures, no token count, and `· 2 agents` while subagents run; a chevron whenever the turn has calls.
- Expanded (`agents`) shows the turn's calls under the row in the order they ran, as the stream draws them: group lines, lone rows, subagent groups, and a `Started in background` row for each background subagent, whose progress is in the background strip instead (decision [0136](../../../../docs/design/decisions/0136-chat-background-strip.md)). Folded (`collapsed`) keeps only the row; with three or more running background items the strip folds to its summary row too.
- A question pauses the turn: no live row, and the turn's calls show in the stream again.

`plan` draws the turn's latest plan, from Claude Code `TodoWrite` and task tools, a Chat bridge's ACP `plan`, or Codex `update_plan` once its rollout records one (decision [0117](../../../../docs/design/decisions/0117-chat-task-board-and-status-line.md)):

- Open (`open`): a flat task board above the composer (`surface-card`, 1px inset `line-hair`, `radius-card`, no elevation), rising in with `presence.rise`. A `Tasks` header with the count `1/4` and a fold chevron, then one 28px row per task: in progress (`accent` spinner, `fg` 500 text on a `fill-faint` row), done (bare `fg-subtle` check, `fg-subtle` text), pending (`line` ring, `fg-muted` text). A message sent while the agent works shows at once at the end of the stream, dimmed with a `Queued` caption, until the transcript records it.
- Folded (`folded`): one 36px row with the current task's icon, `Tasks 3/4 · <task>` (the task in its `activeForm`). The fold lasts until that plan's turn ends. The board folds by itself while a question is open; the question then sits inside the composer, above its text field and a `line-hair` rule, with the first option holding keyboard focus.
- Done (`done`): the board leaves the same way; the stream keeps `Completed 4 tasks` (`fg-subtle` check, `fg-muted` label) between the folded steps and the turn's answer, and `2 files changed +18 −4` (mono 11px, `fg-diff-added` / `fg-diff-removed`) after the turn's last message, summed from the turn's finished edit calls and its subagents'. It opens to one row per file; a file row opens the file's changes in the file peek (the Changes view of 0038 does not exist yet).

While a request is open the composer keeps its text field but refuses to send: the placeholder reads `Pick an option to continue`, or `Answer in the terminal to continue` when the request has no options.

`loadingOlder` adds a `Loading earlier messages` row at the top of the list while the previous page loads. `jumpToLatest` floats a `3 new messages` capsule (`surface-float`, `elevation-overlay`) 10px above the bottom of the list while the user is scrolled up and new entries arrive.

## Props mapping

| Board          | Code              | Notes                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requestMode`  | `request.options` | Derived from whether `options` is provided; omitting `request` hides the request card                                                                                                                                                                                                                                                                                 |
| `onTerminal`   | `onTerminal`      | Same name: request card `Open in terminal` action                                                                                                                                                                                                                                                                                                                     |
| `bare`         | `bare`            | Same name: omits own card background when embedded inside `PaneCard`                                                                                                                                                                                                                                                                                                  |
| `status`       | `status`          | Same name, default `open`; the Chat view maps it from the conversation state, with `statusDetail` as the body line and `onRetry` behind `Try again`                                                                                                                                                                                                                   |
| `loadingOlder` | —                 | Not implemented yet; true while the previous page is loading                                                                                                                                                                                                                                                                                                          |
| `jumpToLatest` | local state       | Shown while the list is scrolled more than 16px above the bottom and entries arrived after the last one seen                                                                                                                                                                                                                                                          |
| `activity`     | `activity`        | `{ step, detail }` while the agent works: `step` from headless `chatStep`, `detail` from its reported state and the round's first message; `· N agents` counts the turn's running `subagent` entries, and the background strip lists the conversation's background `subagent` entries and background tool calls                                                       |
| `plan`         | `plan` entries    | The running turn's plan (the last `plan` entry, `running`) is pinned as `ChatTaskBoard`, folded from its header (`tasksFolded`, the folded plan's id, kept by the pane) and by itself while a request is open; a finished turn keeps `ChatPlanRow` and a `changes` entry (`ChatChangesRow`). Codex records no plan in its rollout (0.175.0), so Codex turns have none |

Code also takes data hardcoded on the board: `entries`, `request`, `onSend`, and `onKey`. `onCopy` copies a message's text from its actions; the Chat view routes it to the clipboard, through the desktop bridge on Desktop, and resolves `false` (with an error toast) only when the write fails; success shows on the button, not in a toast. Code blocks' `Copy` does the same and reads `Copied` with a check. `renderMarkdown` draws `markdown` entries and compaction summaries, and `renderToolLines` colours file excerpts in tool rows, so this library stays below the Markdown and highlighting stacks.

The empty state's data is also hardcoded on the board: `agent` is the agent's identifier (`status.app`) for its mark (the generic Agent mark when unknown), and `where` is the folder and branch; the Chat view passes the terminal's cwd and its worktree branch.

`onSend` is optional: without it the thread is read-only and the composer is not rendered. When `onSend` returns a promise that resolves `false`, the message did not go out and the composer gets the text back (unless something new was typed). Each send brings a scrolled-up list back to the latest; decision 0091 only bars the list from moving on its own.

The pane's Chat view types each message into the same terminal as one paste plus Enter (ADR-0012, SIGO-491). Core refuses it while the agent waits on a request, so a message never lands in a prompt; the toast says to answer the request first. A message with control characters other than newline and tab is refused by the channel. Sending never resizes the PTY: when nobody holds the terminal the sender takes input ownership, as a Quick reply does; when a viewer holds it (this device or another), its lease and size stay and the message goes through without moving ownership. ADR-0012 has the sender acquire ownership in that case too; that gap stays until ADR-0004 folds in the Chat exception.

## Tokens

- `surface-card`: background when not `bare`
- `fill-regular`: user bubble and inline code fill, `Try again` button
- `fill-faint`: loading skeleton, state icon base
- `line`: loading spinner track
- `elevation-overlay`: jump-to-latest capsule shadow
- `danger`: error state icon
- `accent`: live row mark
- `fg-diff-added` / `fg-diff-removed`: changes row counts
- `surface-float`: composer background
- `elevation-composer` / `elevation-composer-focus`: composer shadow at rest / while focused
- `fill-primary`: send button fill
- `fg-on-primary`: send button icon
- `fill-hover`: tool row hover fill
- `line-hair`: session divider and composer hairline border
- `line-focus`: keyboard focus ring
- `fg`: body text, 15 / 24 (`body-xl`)
- `line`: empty-state menu pill ring
- `fg-muted`: tool names and secondary list text
- `fg-subtle`: divider label, summaries, composer placeholder and status text
- `accent`: inline code text
- `status-done`: tool and checklist completion dots
- `status-active`: running dot of a background subagent's row
- `radius-row`: tool row corner radius
- `radius-bubble`: user bubble corner radius
- `radius-inner`: inline code corner radius
- `font-mono`: inline code, commands, IDs

## Accessibility

- Session divider uses `role="separator"` with `aria-label` (`New conversation`).
- Tool rows are `button` elements with `aria-expanded`; decorative icons and dots are `aria-hidden` while the status (`running`, `done`, `failed`, `interrupted`) is included in the accessible name. Code surfaces are labelled regions (`Command output`, `File excerpt`, `Changes`, `Search results`, `Tool input and output`) that take focus, since long lines scroll sideways; the message list is a focusable `Conversation` region for the same reason.
- An open row draws its summary and line numbers in `fg-muted`: `fg-subtle` on `fill-hover` / `fill-faint` reads 4.45:1 in dark (WCAG 1.4.3).
- The `Worked for` fold is a `button` with `aria-expanded`; its open steps are a `group` with the same name. Message actions show on `focus-within` as well as hover, so the Copy button is reachable by keyboard, and its name is `Copy message`.
- Composer textarea has a visually hidden `label`; send button has `aria-label="Send"`.
- The empty state is a `role="status"` section named `What should we work on?`; its pills are buttons named by their menu (`Commands and skills`, `Files and folders`), the key chip `aria-hidden`.
- Loading, the loading-older row and the centred states are `role="status"` (loading adds `aria-busy`), so screen readers hear the change. The jump-to-latest capsule is a `button` whose name includes the count (`3 new messages`); activating it scrolls to the bottom and hides it.

## Do not

- Do not create a separate chat shell; Chat lives inside `PaneCard` (decision 0028).
- Input always targets the same terminal and takes control on send—never add a separate Take control button (decision 0012).
- Do not animate character-by-character typing; append message blocks as they arrive (decision 0033).
- Do not read transcript files or call `terminal.send` inside this component.
- Do not write literal color values.

## Deviations

- The queued bubble is dimmed with `fill-faint` and `fg-muted` text and caption instead of the board's 55% opacity, which reads 3.7:1 for the text and 2.2:1 for the caption (WCAG 1.4.3).
- The board's `sent` block still draws 14 / 22 with a 16 gap; code draws it in the message list, at its 15 / 24 and 20.
- The empty state's title has no -0.01em letter spacing (no tracking token at that step), and `where` is the full cwd: the pane has no home directory to shorten it to `~`.

None. `chatAvailable` remains `false` in the live workbench until the ADR-0012 transcript layer lands (see `pane-card.spec.md`).
