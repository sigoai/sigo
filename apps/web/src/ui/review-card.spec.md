---
board: ReviewCard
component: apps/web/src/ui/review-card.tsx#ReviewCard
---

# ReviewCard (Web)

One Delivery revision of a Local Task, put before the owner: in the Bot conversation, opened from its row under `Needs you` in `Agents`, and on the phone's Home. Same content, order, words and buttons in all three. Board [ReviewCard](../../../../docs/design/ReviewCard.dc.html), rules [answering](../../../../docs/design/rules/answering.md), [design decision 0208](../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md).

## Structure

- Surface: Desktop and Web `surface-popover` (the board says its alias `surface-float`), `radius-panel`, padding 18 / 22 / 16, at most 680px; iOS `surface-card`, radius 26; Android radius 24.
- Header: `Review r1`, and since when. Away from the chat the Bot's mark, its name and its computer are there too (rule A1).
- The title of the Task, never a claim that it is done. Then `What the agent says`: its summary, as plain text and never as Markdown.
- A capsule that counts what is not proven, such as `1 of 3 not verified`. It is there only when something is not met or not verified.
- `What you asked for`: each checklist item whole, with its result in words and what shows it. Not met first, then not verified, then met. Only met items fold, from the seventh on.
- Pictures and `Open preview`, when the agent left some.
- The changes as one row, which opens the whole diff: the sheet of Changes on Desktop and Web, the page of Changes on the phone. Without a repository: `No repository: changes not captured`. Under the row of work in a Lent terminal: `Counted from when you lent the terminal. Your own edits since then may be among them.`
- What `Accept` does, with what is not proven once more. Then `Accept` (filled) and `Request changes…`, and as plain text `Open terminal` in the chat, `Open chat` elsewhere, `Later` on Home.

## Variants

`platform` changes type sizes, corner radius, target height and the direction of the buttons. `place` changes the header and the plain text buttons, nothing else.

## States

- `platform`: desk / ios / android
- `place`: chat / needsYou / home
- `state`: open / note / sending / notSent / offline / offlineNotSent / superseded / resolved / resolvedOnBranch / resolvedInFolder / changesRequested / resolvedElsewhere / supersededLine / changes / leftover / discard / loading / changesLoading / changesFailed
- `checks`: met / unverified / notMet / many / secondRound / none
- `repository`: true / false
- `lent`: true / false
- `pictures`: true / false
- `asked`: true / false
- `focused`: true / false

`asked` puts `Asked by Mei in #eng (Telegram)` under the title when the Task came from an **Outside conversation** ([decision 0218](../../../../docs/design/decisions/0218-outside-conversations-are-read-in-bot-home.md)). No code yet (SIGO-1341).

`superseded` is what a person sees who had r1 open when r2 arrived: gray, no answer, and `Show r2`. `supersededLine` is r1 in the conversation afterwards. `leftover` and `discard` come after `Accept`, only when the Worktree holds more than the accepted revision, and never for a Lent terminal, whose files the Bot does not touch. The host shows `loading` and `changesLoading` only after 300 ms.

`resolvedOnBranch` is an accepted result that Sigo put on a new branch: under the line stand its name and `Copy name`. A result that was on a branch already has no such line. `resolvedInFolder` is one that Sigo could not put on a branch: there stand its whole folder, why, and `Copy path`. Once the folder is gone, only the reason stays. No client opens the folder or the repository: a page and a phone cannot. `resolvedElsewhere` says `Answered elsewhere` and names no device, because Sigo does not record it.

A Review whose Task was canceled is the line `No longer needed`, which the board does not draw.

## Props mapping

| Board        | Code                                          | Notes                                                                                                                                            |
| ------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform`   | -                                             | Desktop shows this Web component; phones have their own                                                                                          |
| `place`      | `place`                                       | `chat` or `needsYou`; `home` exists only on phones                                                                                               |
| `state`      | `review.review`, and which component is shown | `note` is state of the card. `loading` is `ReviewCardLoading`, `changes*` is `ReviewChanges`, `leftover` and `discard` are `LeftoverChangesCard` |
| `checks`     | `review.checklist`                            | `met` and `not_met` cannot be made without what shows it                                                                                         |
| `repository` | `review.changes.kind`                         | `no_repository`; the code also has `none` and `not_captured`, each with its own sentence                                                         |
| `lent`       | `review.changes.note`                         | From `lentChangesNote`; only where files changed (decision 0209)                                                                                 |
| `pictures`   | `review.pictures`                             | `Open preview` stands at an unproven item with `inPreview`                                                                                       |
| `asked`      | Pending                                       | Who asked and where, and a press opens that conversation                                                                                         |
| `focused`    | DOM focus                                     | The card with the keyboard focus shows its key (rule A7); the host focuses what opens because it needs you (rule A16)                            |
| `when`       | `when` of the settled state                   | -                                                                                                                                                |
| `revision`   | `review.revision`                             | -                                                                                                                                                |

The view types are in `@sigo/bots/contract` (`review-view.ts`), one set for Web and Mobile. `local-task-views.ts` there is the one mapping from the protocol.

## Tokens

- `surface-popover`: the card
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
