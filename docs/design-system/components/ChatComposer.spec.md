---
board: ChatComposer
---

# ChatComposer (Pending Implementation)

The message field of every conversation: with an agent, and with a Bot. Board [ChatComposer](../../design/ChatComposer.dc.html), mounted by [ChatThread](../../design/ChatThread.dc.html), [DeskBotChat](../../design/DeskBotChat.dc.html) and [DeskBotNew](../../design/DeskBotNew.dc.html). It includes the agent's own settings, which had a board of their own.

## Structure

- One box, `surface-float`, `radius-panel`, `elevation-composer`, padding 8: add (30px), the text (15 / 24, up to eight lines, then it scrolls), Send (32px).
- Under it a 28px row: the agent's settings (Claude Code: Model, Effort; Codex also Permissions) at 12 / 16 `fg-muted`, and at the right only what is not normal: an upload, a queued message, `Not sent`, a limit from 75% on. A Bot has no such row.
- Menus are the one 28px row with its explanation beside the name; a long explanation wraps. No row of key hints (rule M12).
- While the agent works, Stop takes the place of Send; once something is written, both are there and the message waits for the turn to end.

## Variants

`agent` decides which settings, commands and skills there are, in the agent's own words.

## States

- `agent`: claude / codex
- `state`: idle / typing / working / queue / notSent / image / imageWaiting / plus / mention / command / commandMore / commandFilter / commandLoading / commandNone / commandFailed / commandRemote / skill / skillFilter / model / effort / permissions / usage

`command` to `commandRemote` and `skill`, `skillFilter` are the `/` and `$` menu of [decision 0196](../../design/decisions/0196-chat-commands-and-skills-from-the-agent.md): groups, source labels, the terminal mark, and one line of words when there is no list.

`model` is drawn while the agent works: the new choice shows at once and holds after the turn.

## Props mapping

| Board         | Code                                                               | Notes                                                                     |
| ------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `agent`       | `agent`                                                            | Whose settings, commands and skills are shown; Sigo keeps no list of them |
| `state`       | `draft`, `plusOpen`, `attachments`, `activeTrigger`, open selector | `queue`, `notSent` and the words of `usage` have no code yet              |
| `bare`        | —                                                                  | Mounted in a conversation: no ground of its own                           |
| `who`         | —                                                                  | The name of who gets the message; a Bot has no settings row               |
| `placeholder` | placeholder                                                        | `Or answer in your own words` while a question waits                      |
| `off`         | —                                                                  | Sending would fail now: the text stays, Send is quiet                     |
| `text`        | `draft`                                                            | What is written already                                                   |
| `textSize`    | —                                                                  | Pending: the pane font size                                               |

## Tokens

- `surface-float`: the box
- `surface-popover`, `elevation-overlay`, `line-overlay`, `line-overlay-divider`: menus and the usage card
- `elevation-composer`, `elevation-composer-focus`: the box at rest and with the focus
- `fill-primary`, `fg-on-primary`: Send with something to send
- `fill-regular`: Send with nothing to send, Stop, a file in the text, an open setting
- `fill-strong`: the row the arrow keys are on
- `danger`: `Not sent`
- `accent`: the text cursor
- `fg`, `fg-muted`, `fg-subtle`: text

## Accessibility

- The field is named `Message <name>`. With a menu open it is a `combobox` that controls the list.
- `⏎` sends, `⇧⏎` adds a line, a composition `⏎` only ends the composition, `esc` closes a menu and keeps the text.
- A setting is named `<setting>: <choice>`; its choices are `menuitemradio`.
- The note at the right is a `status`.

## Do not

- Do not keep lists of models, commands or permissions in Sigo.
- Do not shorten what a permission allows.
- Do not lose what was typed when a message cannot be sent.
- Do not show usage while it is normal.
