---
id: 0117
title: "Chat's bottom stack follows the turn: a pinned task board, a status line with the Sigo mark, the question inside the composer, queued messages, and one line each for the finished plan and the changes"
group: Chat view (decided 2026-12-11)
date: 2026-12-11
---

# 0117 Chat's bottom stack follows the turn: a pinned task board, a status line with the Sigo mark, the question inside the composer, queued messages, and one line each for the finished plan and the changes

> Amended by [0174](./0174-options-are-equal-and-answered-where-they-are-read.md) (2026-12-23): no option takes the focus when a question arrives.

> Amended by [0186](./0186-web-request-leaves-the-keyboard-to-a-writer.md) (2026-12-24, Web): a request never takes the keyboard from someone who is writing.

> Partly superseded by [0169](./0169-one-main-line-and-home.md) (2026-12-22, desktop): short options leave the message field and become buttons above it. Long options, the task board and the status line stay.

> 2026-12-11, decided by the owner after trying three prototypes that borrow from the Claude app, Claude Code and Codex. The owner picked the "everything in the stream, task board at the bottom" variant, with the task board modelled on the Claude app's.

## Background

[0116](./0116-chat-quiet-by-default.md) made Chat quiet, but it still showed less of a turn than the agents' own apps do:

- An agent's plan (Claude Code `TodoWrite`, Codex `update_plan`) drew only tool rows that scrolled away. The Claude app keeps the current plan in a box above the input, so you see how far the agent is at a glance.
- The working line said `Working` for every kind of work. Claude Code and the Claude app name the step in progress.
- On desktop, the question sat in a card above the composer: two boxes at the bottom of the pane, and the pointer had to travel from the text field to the card. Claude Code answers a question with ↑↓ and ⏎ in the input area.
- A message sent while the agent worked appeared only once the agent took it. Claude Code and Codex show it as queued right away.
- Nothing summed up a turn's edits; you had to open the Changes view ([0038](./0038-changes-view.md)) to see that files changed.
- Sigo's own brand mark ([0042](./0042-brand-mark-halftone-s.md)) had a loading animation that no product screen used.

Boards: [ChatThread](../ChatThread.dc.html), [RequestCard](../RequestCard.dc.html).

## Decision

All of this reads the agent's transcript only ([ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md)). Sigo adds no plan, queue or summary of its own.

### 1. A task board pinned above the composer

- **Source**: the latest plan of the turn. Claude Code `TodoWrite` gives each task a `content`, an `activeForm` and a `status`; its task tools (`TaskCreate`, `TaskUpdate`, Claude Code 2.1.229) change one task at a time, and their results give the task's id, subject and new status. A Chat bridge's ACP `plan` update sends the whole list each time. Codex `update_plan` gives `step`, `status` and an optional `explanation`, but its rollout file records no plan (checked on Codex 0.175.0), so a Codex conversation has no board until it does (rechecked on 120 local rollouts, including the code inside `exec` calls). Claude Code's task tool results carry no `activeForm`, so those tasks read in their subject. Plan calls no longer draw tool rows in the stream.
- **Place**: in the reading column above the status line and the composer. It does not scroll with the stream. It shows from the turn's first plan call until the turn ends.
- **Surface**: `surface-card` with a 1px `line-hair` ring inside, `radius-card`, no elevation. It does not float: the composer is still the only floating box ([0116](./0116-chat-quiet-by-default.md) §6).
- **Header**: Codex's `explanation` when it gives one (body size, `fg`); otherwise `Tasks` (`fg`, 500). On the right: the count `1/4` (`fg-subtle`, tabular) and a chevron.
- **Rows**: 28px, a 16px icon, body-size text. The task in progress leads, done tasks recede:
  - **In progress**: a spinner (`line` ring, `accent` arc, the colour of the status line's mark); the text is `fg` at 500, on a `fill-faint` row (`radius-row`).
  - **Done**: a bare check in `fg-subtle`, with no circle; the text is `fg-subtle`, with no strikethrough.
  - **Pending**: a 1.5px `line` ring; the text is `fg-muted`.
  - Each row's accessible name ends with `done` or `in progress`.
- **Long plans**: past six tasks, the rows scroll inside the board and keep the task in progress in view.
- **Fold**:
  - The header folds the board to one 36px row: the current task's icon, `Tasks 1/4` and `· <task>` in `fg-subtle`, then a chevron. The task reads in its `activeForm` while the agent works on it.
  - The fold is remembered per pane on this device until the plan ends.
  - While a question is open, the board folds by itself and opens again after the answer, unless you folded it.

### 2. The status line names the step and carries the Sigo mark

This replaces the spinner and `Working` of [0116](./0116-chat-quiet-by-default.md) §4. The rest of that line stays: the elapsed time, `· 2 agents` with its fold, and the subagent rows.

- **Mark**: the 16px small-size halftone mark ([0042](./0042-brand-mark-halftone-s.md): 21 S dots and the 20-dot ring) in `accent`.
  - While the agent works, a bright stretch runs along the S stroke once every 1.6s. Dots behind it fade, and the ring stays at 35%.
  - Under reduced motion, and on boards, it is the still frame, with the bright stretch on the middle of the stroke.
- **Text**: what the agent is doing now, in `fg-muted` with the shimmer, cut with an ellipsis. It is taken from the first of these that exists:
  1. The one tool call in flight. A command's own `description` is used, or else the verb and the target: `Reading request-card.tsx`, `Editing request-card.tsx`, `Searching for "status-attention"`. A subagent call uses its task.
  2. When several calls run at once, or none does, the `activeForm` of the task in progress.
  3. `Working`.
- **Stop**: stays in the Send slot ([0108](./0108-chat-stop.md)). The line shows no key hint.

### 3. Desktop: the question moves into the composer

- **Layout**: when a request is open, the composer grows a question part above its text field. The part holds the request card's content: the header `Waiting for reply · 4 min`, the question, then the option rows or the terminal hint. A `line-hair` rule separates it from the text field. The bottom of the pane has one box, not a card and a composer.
- **Keyboard**:
  - When the question opens, the first option holds keyboard focus, marked with `fill-hover` and a `›` in `fg-muted` before its keycap. This is focus, not a recommendation ([0031](./0031-chat-request-card.md) holds).
  - ↑ and ↓ move the focus, 1–9 pick an option directly, and ⏎ picks the focused option.
- **Text field**: it stays, but sending is still refused while the agent waits on a request (Core accepts no message then, so nothing lands in the prompt). Its placeholder says what to do instead: `Pick an option to continue`, or `Answer in the terminal to continue` when the options are only there. Replying in your own words is a later change: Core would first have to pick the agent's own option for it, such as Claude Code's `No, and tell Claude what to do differently`.
- **The keyboard is only taken in the thread it already sits in**: the first option takes DOM focus when the request arrives while focus is inside the same thread; a pane in the background only shows the mark.
- **Unchanged parts**: unreadable options ([0057](./0057-mobile-inbox-cards-match-desktop.md)) keep the hint and `Open in terminal` (Web still shows the terminal's last lines and keys there until SIGO-319, so Claude Code and Codex prompts can be answered from Chat), and an answer from another device ([0092](./0092-request-card-answered-elsewhere.md)) shows the settled state in the same place before it leaves.
- **iOS** keeps the card above the composer ([0116](./0116-chat-quiet-by-default.md) §1).

### 4. Queued messages

- A message sent while the agent works shows at once at the end of the stream, as a user bubble at 55% opacity with the caption `Queued` (caption size, `fg-subtle`).
- It becomes a normal bubble when the agent's transcript records it.
- The agent's own input queues it. Sigo does not hold, reorder or drop it.

### 5. The end of a turn leaves one line for the plan and one for the changes

- **Plan**: when the turn ends, the board leaves with the `rise` presence reversed. The stream keeps one row where the last plan update was: `Completed 4 tasks`, or `Completed 2 of 4 tasks` if the turn stopped early. It is styled like a tool group row ([0101](./0101-chat-tool-calls-fold-into-groups.md)): a chevron, a `fg-subtle` check and a `fg-muted` label. It opens to the task list in the board's row style.
- **Changes**: when the turn edited files, a row follows the turn's last message: `2 files changed`, then `+18 −4` in mono 11px (`fg-diff-added`, `fg-diff-removed`). The counts come from the turn's edit calls (Claude Code `Edit`, `MultiEdit`, `Write`; Codex `apply_patch`). It opens to one row per file, and a file row opens that file in the Changes view ([0038](./0038-changes-view.md)); until that view exists, it opens the file's changes in the file peek.

## Rationale

- **The plan is the turn's outline.** Pinning it where your eyes rest (above the input) answers "how far is it" without scrolling. Folding it during a question keeps the answer one glance away.
- **Naming the step beats a generic `Working`.** The transcript already carries the step, so showing it costs nothing and is always accurate.
- **One box at the bottom.** Docking the question into the composer leaves one place to act, whether you pick an option or write a reply, and the keyboard path matches Claude Code's.
- **The brand mark, used for a state.** The halftone S already had a loading animation. Using it at 16px for the one thing that is always moving makes Sigo recognisable without adding colour or chrome.
- Queued messages and the changes line are what Claude Code and Codex already show. Both come straight from data Sigo already reads.

## Superseded old decisions

- [0116](./0116-chat-quiet-by-default.md):
  - §4: the spinner and `Working`. The mark and the current step replace them.
  - §6: the task board is a second, flat box, and on desktop the request card moves into the composer.
- [0031](./0031-chat-request-card.md): on desktop the card no longer stands above the composer.
- [0101](./0101-chat-tool-calls-fold-into-groups.md): plan calls (`TodoWrite`, `update_plan`) no longer draw tool rows.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
