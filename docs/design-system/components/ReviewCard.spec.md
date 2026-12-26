---
board: ReviewCard
---

# ReviewCard (Pending Implementation)

One Delivery revision of a Local Task, put before the owner: in the Bot conversation, opened from its row under `Needs you` in `Agents`, and on the phone's Home. Same content, order, words and buttons in all three. Board [ReviewCard](../../design/ReviewCard.dc.html), rules [answering](../../design/rules/answering.md), [design decision 0208](../../design/decisions/0208-one-review-card-and-the-failed-question.md).

## Structure

- Surface: Desktop and Web `surface-float`, `radius-panel`, padding 18 / 22 / 16, at most 680px; iOS `surface-card`, radius 26; Android radius 24.
- Header: `Review r1`, and since when. Away from the chat the Bot's mark, its name and its computer are there too (rule A1).
- The title of the Task, never a claim that it is done. Then `What the agent says`: its summary, as plain text and never as Markdown.
- A capsule that counts what is not proven, such as `1 of 3 not verified`. It is there only when something is not met or not verified.
- `What you asked for`: each checklist item whole, with its result in words and what shows it. Not met first, then not verified, then met. Only met items fold, from the seventh on.
- Pictures and `Open preview`, when the agent left some.
- The changes as one row, which opens the whole diff: the sheet of Changes on Desktop and Web, the page of Changes on the phone. Without a repository: `No repository: changes not captured`.
- What `Accept` does, with what is not proven once more. Then `Accept` (filled) and `Request changes…`, and as plain text `Open terminal` in the chat, `Open chat` elsewhere, `Later` on Home.

## Variants

`platform` changes type sizes, corner radius, target height and the direction of the buttons. `place` changes the header and the plain text buttons, nothing else.

## States

- `platform`: desk / ios / android
- `place`: chat / needsYou / home
- `state`: open / note / sending / notSent / offline / superseded / resolved / changesRequested / resolvedElsewhere / supersededLine / changes / leftover / discard
- `checks`: met / unverified / notMet / many / none
- `repository`: true / false
- `pictures`: true / false
- `focused`: true / false

`superseded` is what a person sees who had r1 open when r2 arrived: gray, no answer, and `Show r2`. `supersededLine` is r1 in the conversation afterwards. `leftover` and `discard` come after `Accept`, only when the Worktree holds more than the accepted revision, and never for a Lent terminal, whose files the Bot does not touch.

## Props mapping

| Board        | Code                                     | Notes                                                                          |
| ------------ | ---------------------------------------- | ------------------------------------------------------------------------------ |
| `platform`   | -                                        | Separate Web and Mobile components; Desktop shows the Web one                  |
| `place`      | `place`                                  | Pending                                                                        |
| `state`      | `revision.review` and the call in flight | Pending. `offline` is the connection to the computer that keeps the Task       |
| `checks`     | the results of the checklist             | Pending: from the evidence of SIGO-1324                                        |
| `repository` | whether the evidence has a diff          | Pending: from the evidence of SIGO-1324                                        |
| `pictures`   | the media of the evidence                | Pending                                                                        |
| `focused`    | -                                        | Desktop and Web only: the card with the keyboard focus shows its key (rule A7) |
| `when`       | when it was settled                      | Pending                                                                        |
| `revision`   | `revision.number`                        | 1 when nothing is given                                                        |

## Tokens

- `surface-float`, `surface-card`: the card on Desktop and on the phone
- `elevation-composer`, `elevation-overlay`: in the chat, and over a page
- `line-focus`: the card or field with the keyboard focus
- `fill-primary`, `fg-on-primary`: `Accept`
- `fill-regular`, `fill-strong`: other buttons, the capsule, pictures
- `fill-faint`: the offline and superseded blocks, the note field
- `status-done`: the check of a met item
- `danger`, `fg-on-danger`: `Not sent`, and the button that discards changes
- `fg-diff-added`, `fg-diff-removed`: counts and lines of the diff
- `fg`, `fg-muted`, `fg-subtle`, `fg-disabled`: text

## Accessibility

- The `section` is named `Review r1: <title>`. Each result is a word, so the marks are hidden from a screen reader.
- `Accept` takes a click, a tap or `⌘⏎` on the card with the focus, never a bare `⏎`.
- `Computer offline`, `Not sent` and `Superseded by r2` are announced.

## Do not

- Do not cut or fold an item that is not met or not verified.
- Do not use red or amber for a result: red is needs you, an error or destroying (rule A15).
- Do not show text of an agent or a tool as Markdown or as a link.
- Do not call a claim of the agent a check.
- Do not let `Accept` count while the computer is offline, and do not keep it to send later.
