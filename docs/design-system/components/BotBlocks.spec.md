---
board: BotBlocks
---

# BotBlocks

What stands in the text of a Bot's conversation and in no other chat: the Tasks it gave out, what another Bot was asked and said, and what began a turn that nobody typed. Everything else is [ChatBlocks](./ChatBlocks.spec.md). Board [BotBlocks](../../design/BotBlocks.dc.html), [decision 0225](../../design/decisions/0225-a-calm-bot-chat-and-two-pages.md); for Routines, [decision 0233](../../design/decisions/0233-a-routine-has-a-page-and-each-time-a-conversation.md); for a message that waits, [decision 0238](../../design/decisions/0238-a-bot-has-more-conversations-with-its-owner.md).

In code only the Tasks exist: `LocalTaskRows` in `apps/web/src/ui/bot-blocks.tsx` and `apps/mobile/src/ui/patterns/local-task-rows/LocalTaskRows.tsx`, with the views of `localTaskHome` in `@sigo/bots/contract`. The blocks of another Bot and of a Routine, and the line of a message that waits, have nothing behind them yet.

## Structure

- One card, `radius-panel` (phone 26 / 24), `surface-pane` with a .5px `line` inside; `surface-card` on the phone. No shadow: it does not ask.
- A row for each Task, agent or Bot, at least 58px (phone 66pt), with a hairline between two: the mark (22px, phone 26), the name 15 / 22 at 500, one sentence about now 13 / 18, and at the right end the sign of the sidebar (board [StateMark](../../design/StateMark.dc.html)): the red dot or the working mark, or nothing.
- A Task that nobody has yet has an empty ring in the place of the mark.
- More than five Tasks end with `Show all 8`.
- Another Bot has the same row; under it, in line with the name, its own words, and at the right its recording (148 x 88; on the phone below the words, as wide as they are).
- What a Routine reported, in the Main conversation: the time, the name of the Routine and how its report begins, on one line in the middle (two on the phone). The whole line opens its conversation.
- A Routine the owner asked for in the conversation: a clock, its name, when it runs, and on the desk `Start now`. It opens the page of the Routine; the phone has `Start now` there.
- What began a Routine conversation: the time, the name of the Routine, which opens its page, and what started it.
- A message of the owner that the Bot cannot answer yet: one line under it, 14 / 20 (phone 15 / 20) in `fg-muted`, that says what it waits for. No card, no button and no motion; it is a `status`.

## Variants

`platform` changes type sizes, corner radius and target height.

## States

- `platform`: desk / ios / android
- `block`: tasks / tasksMixed / task / taskWaits / taskAgain / taskFromRoutine / tasksStuck / routineMade / botAsked / botAnswered / botOffline / fromBot / fromRoutine / fromRoutines / startedSchedule / startedLate / startedCondition / startedWebhook / startedUnsigned / startedByYou / waitsTurn

A row that needs the owner has the red dot, and its sentence is in `fg`. The words are the same everywhere: `Needs your answer`, `Claude Code is …`, `Starts next`, or why it stands still.

## Props mapping

| Board      | Code    | Notes                                                                |
| ---------- | ------- | -------------------------------------------------------------------- |
| `platform` | -       | Separate Web and Mobile components                                   |
| `block`    | `tasks` | What each row says comes with it; requests between Bots do not exist |
| `bare`     | -       | Board only: the conversation has the ground and the margins          |

## Tokens

- `surface-pane`, `surface-card`: the card on Desktop and on the phone
- `line`, `line-hair`: its edge, and between two rows
- `fill-hover`: a row under the pointer
- `fill-regular`, `fill-strong`: the button when another Bot cannot be reached, and the ground of a recording
- `status-attention`, `status-active`: the sign
- `line-control`: the ring of a Task that nobody has yet
- `fg`, `fg-muted`, `fg-subtle`: text

## Accessibility

- Every row is one button named after the Task and its sentence; the red dot says `Needs you`.
- The other Bot is a section named after it and what it was asked. What it does now is a `status`.

## Do not

- Do not put the words of another Bot in a bubble: a bubble is what the owner wrote.
- Do not put a number, a time or a revision in a row: they are on the page of the Task.
- Do not add a second Task card when a Task changes. The first one changes in place.
- Do not put the line of a message that waits in a box or give it a colored edge: it is plain text where it applies.
