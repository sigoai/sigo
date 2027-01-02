---
board: ReviewCard
component: apps/mobile/src/ui/patterns/review-card/ReviewCard.tsx#ReviewCard
---

# ReviewCard (Mobile)

One Delivery revision of a Local Task, put before the owner: in the card at the bottom of the Bot conversation, above the message field. Same content, order and words as on the desk. Board [ReviewCard](../../../../../../docs/design/ReviewCard.dc.html), rules [answering](../../../../../../docs/design/rules/answering.md), design decisions [0208](../../../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md), [0225](../../../../../../docs/design/decisions/0225-a-calm-bot-chat-and-two-pages.md) and [0279](../../../../../../docs/design/decisions/0279-the-phone-answers-at-once.md).

## Structure

- At the bottom of the conversation it has no surface of its own (`place` `bottom`). Elsewhere: `surface-card`, padding 16 / 18 / 18, radius 26 on iOS and 24 on Android.
- What is read scrolls inside the card; the buttons stay below it.
- Pictures first, when the agent left some.
- The title of the Task, never a claim that it is done.
- On Home the Bot's mark, its name and its computer are there too (rule A1), and `The agent says:` with its summary, as plain text and never as Markdown. In the chat the Bot has just said it, so the summary stands there only when there is no checklist.
- Each checklist item whole. Not met first, then not verified, then met. What is not met or not verified says so in words; a met item is a tick, and a press shows what proves it. The met items are one line with a tick, `2 checked`, which a press opens.
- `Accept` (filled) and beside it `Request changes…`, which gives the words to the message field. From the press on only the pressed button is there: `Accepting…`, then a tick and `Accepted` for 0.6 seconds. What `Accept` does not do is said nowhere.
- `6 files changed` is a line under the items and opens the whole diff: a page of its own. Without a repository: `No repository: changes not captured`. In the work of a Lent terminal: `Counted from when you lent the terminal. Your own edits since then may be among them.`
- `Open chat` and `Later` as plain text on Home.

## Variants

`platform` changes type sizes, corner radius, target height and the direction of the buttons. `place` changes the header and the plain text buttons, nothing else.

## States

- `platform`: desk / ios / android
- `place`: chat / needsYou / home
- `state`: open / note / sending / accepted / notSent / offline / offlineNotSent / superseded / resolved / resolvedOnBranch / resolvedInFolder / changesRequested / resolvedElsewhere / supersededLine / changes / leftover / discard / loading / changesLoading / changesFailed
- `checks`: met / unverified / notMet / many / secondRound / none
- `repository`: true / false
- `lent`: true / false
- `pictures`: true / false
- `asked`: true / false
- `focused`: true / false

`asked` puts `Asked by Mei in #eng (Telegram)` under the title when the Task came from an **Outside conversation** ([decision 0219](../../../../../../docs/design/decisions/0219-outside-conversations-are-read-in-bot-home.md)). No code yet (SIGO-1341).

`superseded` is what a person sees who had a result open when a newer one arrived: gray, no answer, and `Show it`. `supersededLine` is the old one in the conversation afterwards: `Replaced by a newer one`. `leftover` and `discard` come after `Accept`, only when the Worktree holds more than the accepted revision, and never for a Lent terminal, whose files the Bot does not touch. The host shows `loading` and `changesLoading` only after 300 ms.

`resolvedOnBranch` is an accepted result that Sigo put on a new branch: under the line stand its name and `Copy name`. A result that was on a branch already has no such line. `resolvedInFolder` is one that Sigo could not put on a branch: there stand its whole folder, why, and `Copy path`. Once the folder is gone, only the reason stays. No client opens the folder or the repository: a page and a phone cannot. `resolvedElsewhere` says `Accepted on another device` and names none, because Sigo does not record it.

A Review whose Task was canceled is the line `You canceled the Task`, which the board does not draw.

## Props mapping

| Board        | Code                                          | Notes                                                                                                                                                                                                   |
| ------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`   | -                                             | By the device                                                                                                                                                                                           |
| `place`      | `place`                                       | `chat` or `home`; `needsYou` exists only on Desktop and Web                                                                                                                                             |
| `state`      | `review.review`, and which component is shown | `note` is the message field of the chat (`onRequestChanges`), or state of the card. `loading` is `ReviewCardLoading`, `changes*` is `ReviewChanges`, `leftover` and `discard` are `LeftoverChangesCard` |
| `checks`     | `review.checklist`                            | `met` and `not_met` cannot be made without what shows it                                                                                                                                                |
| `repository` | `review.changes.kind`                         | `no_repository`; the code also has `none` and `not_captured`, each with its own sentence                                                                                                                |
| `lent`       | `review.changes.note`                         | From `lentChangesNote`; only where files changed (decision 0209)                                                                                                                                        |
| `pictures`   | `review.pictures`                             | `Open preview` stands at an unproven item with `inPreview`                                                                                                                                              |
| `asked`      | Pending                                       | Who asked and where, and a press opens that conversation                                                                                                                                                |
| `focused`    | -                                             | Desktop and Web only                                                                                                                                                                                    |
| `bare`       | `place` is `bottom`                           | An open Review in the card at the bottom of the conversation                                                                                                                                            |
| `when`       | `when` of the settled state                   | -                                                                                                                                                                                                       |
| `revision`   | `review.revision`                             | -                                                                                                                                                                                                       |

The view types are in `@sigo/bots/contract` (`review-view.ts`), one set for Web and Mobile. `local-task-views.ts` there is the one mapping from the protocol.

## Tokens

- `surface-card`: the card
- `fill-primary`, `fg-on-primary`: `Accept`
- `fill-key`: other buttons
- `fill-regular`, `fill-strong`: the offline and superseded blocks, the note field, pictures, the capsule
- `status-done`: the check of a met item
- `danger`, `fg-on-danger`: `Not sent`, and the button that discards changes
- `fg-diff-added`, `fg-diff-removed`: counts and lines of the diff
- `fg`, `fg-muted`, `fg-subtle`, `fg-disabled`: text

## Accessibility

- The card is named `Review: <title>`. Each result is a word for a screen reader, so the marks are hidden from a screen reader.
- Each button is at least 44pt high (48dp on Android), and Return in the field makes a new line.
- `Computer offline`, `Not sent` and `There is a newer result` are announced.

## Do not

- Do not cut or fold an item that is not met or not verified.
- Do not use red or amber for a result: red is needs you, an error or destroying (rule A15).
- Do not show text of an agent or a tool as Markdown or as a link.
- Do not call a claim of the agent a check.
- Do not let `Accept` count while the computer is offline, and do not keep it to send later.
