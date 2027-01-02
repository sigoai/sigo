---
board: BotReply
---

# BotReply

What a Bot does now, text that is not a plain finished answer, and what it did with its memory. Board [BotReply](../../design/BotReply.dc.html), [decision 0277](../../design/decisions/0277-every-message-to-a-bot-has-an-outcome.md); every word is in the [rules](../../design/rules/words-and-marks.md#messages-to-a-bot). A finished answer is [ChatBlocks](./ChatBlocks.spec.md). In code are the line about now, text that is written, a stopped and a withdrawn answer, and the lines about its memory. Web: `BotNowLine`, `BotLiveReply`, `BotReplyBody` and `BotMemoryLines`. Mobile: `BotNowLine`, `BotLiveReply`, `BotReplyBubble`, `BotWithdrawnReply` and `BotMemoryLines`. The lines under a text are `BotReplyNote` in both libraries of components. Words and states are in `contexts/bots/src/contract/reply-view.ts`. `summaryFailed` is a `BotReplyNote` at the end of the conversation.

## Structure

- What it does now: one `status` line, 14 / 20 (phone 15 / 20), words with the light that goes through them in two seconds, then the time in `fg-muted` from the fifth second. It changes in place. When the Bot goes on after it wrote something, the line stands under that text.
- Text that is written: the newest words fade from `fg` to 22% of it, and reach full color within 300ms. With reduced motion there is no fade. Web lays the color over the text with the CSS Custom Highlight API, in four steps, and a browser without it shows full color.
- Withdrawn text: `fg-muted`, struck through; on the phone the bubble has a line in `line-control` and no ground.
- Under the text, 13 / 20 (phone 15 / 20) in `fg-muted`: what happened, and one button in `fg` at 500 right after the last word, also on the second line.

## Variants

`platform` changes type and bubbles. `width` only shows how the lines wrap.

## Tokens

- `surface-card-plain`
- `line-control`
- `radius-row`
- `fill-hover`
- `fg`
- `fg-muted`

## States

- `platform`: desk / ios / android
- `state`: thinking / step / stepLong / writing / stopped / withdrawn / remembered / corrected / forgot / undone / rememberedMany / summaryFailed
- `width`: wide / narrow

## Accessibility

- The line about now is a `status` with the words only; the time is not read each second.
- Text that is written is announced when it is finished, not word by word.
- Withdrawn text stands in `del`, and the reason follows it. The old words of a correction stand in `s`.
- With reduced motion the words stand still and the newest text is in full color.

## Do not

- Do not name a tool, and do not leave a list of steps behind.
- Do not take away text that was shown.
- Do not say `Remembered:` because the Bot says so: only what changed in the file counts.

## Props mapping

| Board      | Code                             | Notes                                                         |
| ---------- | -------------------------------- | ------------------------------------------------------------- |
| `state`    | `words`, `since` of `BotNowLine` | The computer writes the words; `since` is when the step began |
| `platform` | -                                | Separate Web and Mobile components                            |
| `width`    | -                                | Board only: shows how the line wraps                          |
| `who`      | `avatar` of `BotNowLine`         | Phone only: the mark that moves beside the line (0279)        |
| `bare`     | -                                | Board only: the conversation has the ground and the margins   |
