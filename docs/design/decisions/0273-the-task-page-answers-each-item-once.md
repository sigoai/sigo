---
id: 0273
title: "The Task page answers each item once, and reviewing is one row"
group: Workspace collaboration (decided 2027-01-01)
date: 2027-01-01
---

# 0273 The Task page answers each item once, and reviewing is one row

> 2027-01-01, direction approved by the owner on a prototype. Desktop and Web. Boards: [`DeskTaskDetail`](../DeskTaskDetail.dc.html), [`TaskResult`](../TaskResult.dc.html) and the new [`TaskChecklist`](../TaskChecklist.dc.html). Code follows.

## Background

- **The checklist stood on the page twice**: with empty boxes in the description, and again with the verdicts in the Result, in another order. A reviewer compared the two lists by hand.
- **The review card took a fifth of the window** and repeated what the Result says just above it.
- **After `Accept` the page ended.** The next result was two steps away, and a wrong press could not be taken back.
- The text was 14px in a column that scrolled beside facts that did not, and empty facts all said `Add`.

## Decision

### One checklist

- **Once a result answers the checklist, each item in the description has the agent's verdict in place of its checkbox**, in the order the person wrote. `Met` is one line, and one with a note has an arrow at its end that opens it. In the description only the arrow does, because a press on the words puts the caret there. `Not met` and `Not verified` say so in words and are always open. Below stands who checked it: `Checked by Claude Code in r2. 2 of 3 met`.
- **The Result does not repeat the list.** An earlier result that is opened shows its own, because the description has the verdicts of the newest one only.
- **A person's tick and an agent's verdict are two facts.** The box for the tick is at the end of the row: always there on what is not met or not verified, because that is what a person checks by hand, and under the pointer or with the keyboard on the rest. Ticking changes no verdict and no count. **Once the result is accepted an empty box goes**, because nobody is asked to check any more, and a tick that a person made stays. Until then a Guest sees ticks and no empty boxes.
- **The verdicts are drawn beside the text and are never in the shared document.** Nobody can edit them, and they are in no export and no version of the description.
- **When the checklist was changed after the delivery, the checkboxes are back**, because the verdicts answer other words. That happens while somebody types, and the verdicts return when the words do. The verdicts stay in the Result under the note that says so. A tick is not such a change.
- With several lists in one description, the line on who checked it stands under the last one.

### The Result

- The order is the summary, the pictures, the checks that did not pass, those that passed in one line, the pull request, and what Sigo recorded.
- **The heading names who speaks**: `r2 by Claude Code`. All of it down to the line is the agent's claim. Below the line, `Recorded by Sigo` has the changed files, the branch and the commit in one row.
- **A check that failed has the neutral mark of `Not met`** and its word, not a red cross: red is for what needs you and for errors (rule [A15](../rules/answering.md)). One that was skipped stays open too.
- **A picture opens in a viewer over the window.** In the Desktop app it lies over the page, because a page draws only inside of its own frame. The left and right arrows go round all files of the result, `Esc` closes it, and the focus returns to the picture. `⌘⏎` and `J` do nothing while it is open.
- A Bot's result looks the same as the one of a person's own agent. There is one Result and one checklist.

### The next step

- **The card is one row of 56px**: what waits, and under it the risk, counted by kind: `1 not met, 1 not verified, 1 check failed`. A skipped check counts too. Without a risk it says `All 3 met`, or nothing when there was no checklist. `Request changes…` and `Accept` are at its right.
- `Request changes…` opens its field in the same row, which grows with the text up to half of the window and then scrolls. What was written is kept as before ([0067](./0067-delivery-and-review.md)).
- **After `Accept` it names the next result that waits for this person** and has `Review next` and `Undo`. When nothing waits it says so and leads to `All Tasks`.
- **The next result is the next one of the list that the Task was opened from**, then those before it, then the longest wait. The decision works without a connection, and so does `Review next`: the card then also says that it is sent later.
- While a Task with a result is open, on its own page or in the panel beside its Project, the card that tells who waits ([0215](./0215-task-comments.md)) does not ask for another review of the same Workspace. The page leads there itself, and two cards would have two filled buttons.
- **One round of work is reviewed once, with the Task above** ([0067](./0067-delivery-and-review.md), [ADR-0132](../../adr/0132-sigo-is-built-with-sigo-tasks.md)). `Review next` never leads to a result that is reviewed with another one, and after `Accept` the results that it settled are not the next ones, also without a connection. The choice uses the same rule as the Service, by which the Inbox counts.
- **What `Accept` also settles has a line of its own** below the risk: `Accept also settles 4 sub-tasks. Not everything is met and verified in PAY-45.` It wraps and is never cut, and the row grows with it. The risk line counts only what this result says, so the two cannot be mixed up. When a result below changes, the card is another one and takes no press for 600ms.
- **A result that is reviewed with the Task above has the same row**: `r1 is reviewed with PAY-40`, with `Request changes…` and `Open PAY-40`. Neither is filled, because nothing is asked here.
- In the panel beside a Project there is no list, so the Task has no place and no arrows, and the card leads `Back to Project` when nothing else waits.
- `J` is the next Task of the list everywhere on this page. `Review next` shows `J` only while both lead to the same Task.
- After the card changed it takes no key and no click for 600ms, so a second `⌘⏎` neither accepts the next result nor leaves the page.
- Everything else that the card says today stays: a newer result, a teammate, nobody, offline, changes asked for. Choosing a Bot, answering a question and a failure keep the taller card, because they need more than one line.
- **It lies over the page and covers nothing for good**: the page ends 24px above it. The line that somebody writes stays above it too.

### `Undo` needs the Service

`decideTaskDelivery` refuses a decision on a closed Task, and the decision is in the record that everyone sees. So `Undo` is **a withdrawal of the decision**: recorded in the Activity, synced, and allowed only to the person who decided, while the revision is still the newest and no work started since. It opens the revision again and gives the Task the status it had before. A decision that is held back and sent late is no substitute: the page would say `Accepted` while nobody else sees it, and closing the window would lose it (P4 over P1). Until the Service has it (SIGO-1592), the app shows `Review next` without `Undo`.

### Reading

- Text is 15/24, a heading in it 18/24 with 28px above and 10px below, paragraphs are 12px and list items 6px apart. The column is 720px with one left edge for the title, the text, the marks and the words of the card.
- **The whole page scrolls**, with its bar at the edge of the card (rule [M20](../rules/main-window.md)). The facts stay in sight.
- **The title is edited where it stands.** Size, width and lines are those of the title, and the ring is outside of it. `Return` saves, `Esc` puts it back.

### Title row and facts

- The parent is only its number there; its name and how far it is stand under the title. The title joins the row once it has scrolled away.
- `3 / 12` is the place in the list that the Task was opened from. The list is kept as it was then, so an accepted Task does not change the numbers. Opened from a link there is no list: no number, and no arrows.
- `Copy link` is a button. The arrows are `K` and `J`.
- **An empty fact is an action**: `Set priority`, `Add date`, `Add to project`, `Add label`.
- A sub-task has the Project of its parent, in one line: `Payments v2`, `as PAY-40`.
- **A related Task is one line** and cut at its end, unfinished ones first. Of five or more, three are shown and then `2 more`. A fourth is shown, because `1 more` would take the same line.
- In a narrow window the facts are one line under the title.

## Rationale

P1 decides: the reviewer reads each item once, with its answer, and goes from one result to the next without leaving the page. P2 keeps the tick and the verdict apart. P3: the checklist is one component, because three places show it.

## Changed from the prototype

- The title stays 22/28, the one size of a page title (rule page [Text sizes](../rules/text.md)).
- A met item shows that it opens. The word `Evidence` came only under the pointer, which a keyboard does not have.
- A failed check is neutral, `Request changes…` keeps its dots as on every Review, `J` has one meaning, and no group ends in `1 more`.
- `Recorded by Sigo` is a heading. In the prototype nothing told the recorded files from the claims above them.

## Rejected alternatives

- **The verdicts in the Result and a link from the description.** Then the list is still there twice.
- **Ticking the boxes for the agent.** Nobody could tell what a person had looked at.
- **What is not met first, in the description.** The list is the person's text, and its order means something. The card counts what is open.

## Amended decisions

- [0066](./0066-task-detail.md): the page header, the width and the scrolling, and the facts in a narrow window.
- [0067](./0067-delivery-and-review.md): the verdicts move to the description in the order written, the two headings become one name and `Recorded by Sigo`, and the card is one row that stays after `Accept`.
- [0075](./0075-task-description-no-acceptance-field.md): an agent does not tick an item that it verified; its verdict stands beside it.
- [0208](./0208-one-review-card-and-the-failed-question.md): only for a Workspace Task, what is not met no longer comes first. The Review card of a Local Task stays as it is.

## Corresponding check rules

- Rules [M14](../rules/main-window.md), [A20](../rules/answering.md) and the roles in [Text sizes](../rules/text.md). `pnpm design:check` covers the boards; the rest is checked by eye.

## Settled later

- **Only the person who decided may withdraw the decision.** A teammate reopens the Task instead. SIGO-1592 adds the withdrawal to the Service.
- **The phone follows later** (SIGO-1593). Until then its page of a Task shows the list in the Result.
