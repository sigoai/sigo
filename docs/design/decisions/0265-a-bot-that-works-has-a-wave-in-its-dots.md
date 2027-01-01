---
id: 0265
title: "A Bot that works has a wave running through its dots"
group: Bots (decided 2026-12-31)
date: 2026-12-31
---

# 0265 A Bot that works has a wave running through its dots

> 2026-12-31, decided by the owner on comparison pages. All platforms. Boards: [`MarkIcon`](../MarkIcon.dc.html), [`DeskShell`](../DeskShell.dc.html), [`DeskBotChat`](../DeskBotChat.dc.html), [`DeskBotNew`](../DeskBotNew.dc.html), [`IOSBotsList`](../IOSBotsList.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html).

## Background

- **Nobody could see that a Bot works.** Its row on the desktop had no mark, and on the phone the only sign was in the list, for work it had given to an agent. While it wrote an answer, no list said so.
- **Its face was stiff.** Some Bots had strong dots and others were pale all over, and at the size of a row 9 columns of dots ran into each other.

## Decision

- **The disc of dots stays the face of a Bot** ([0051](./0051-bot-home-and-sidebar.md), [0052](./0052-bot-create.md)), with the pattern of its seed. It is drawn better: 7 columns up to 24px, 9 below 48px, 11 from there, and every Bot goes the whole way from faint to strong.
- **A Bot that works has its own wave running through its dots**, once in 2 seconds and at least 12 pictures a second. The wave starts and ends at the still mark. Only the mark that stands for the Bot itself moves: its row in a list and the name of its page. Beside a Task, in a menu, in a card or in the conversation it is still.
- **A Bot works** while it answers in any conversation, and while an agent or another Bot is at something it gave out. A Bot that needs you, is paused or whose computer is offline does not move.
- **The word and the state mark stay.** On the desktop a Bot row ends with the same mark as an agent: needs you, working, or done when it has something new. At rest it has none. On the phone a row that works has its line in `fg` and the spinner, and the line under the name of the Bot says `Working`.
- **Speed comes before motion.** No JavaScript runs per picture: the pictures are drawn once and moved, or one native clock drives all marks. Nothing runs for a mark that rests, that is out of view, or with reduced motion.
- **No light runs through words in a list.** It costs about four times as much as all moving marks of the same list together.
- **The first page of a new Bot** has its mark in 52px, one question, and three ideas as one card.

## Rationale

- P2: the state is on the Bot, where its name is, and nobody has to open it.
- The dots are the theme of Sigo. The same dots already flow at the end of a folded row and in the mark of a Space, so motion in them reads as work without a new sign.
- Measured in Chromium with 24 marks at work: about 11% of one core, and under 0.5ms of main thread in a second. A light through 24 lines of words took 43%.
- Measured in the Desktop window with 5 Bots at work: 0.6ms of each frame and no late frame, with the CPU of the window at 4% instead of 2%. In the phone app on a simulator (debug build) two working Bots take 12% of one core, as much as the spinner of a row alone, because one animation clock serves all.

## Rejected alternatives

- **Eight new shapes** (blobs with eyes, rings, orbits, bars and others). The owner found them ugly, and one was too close to Grok Bot. There is no face with eyes.
- **A light that goes through the dots, or a ripple from the middle.** They cost the same and look less like the Bot, whose own pattern is a wave.
- **A special picture for `Needs you`.** The red mark says it, and what waits stands still.

## Superseded old decisions

- [0051](./0051-bot-home-and-sidebar.md): the size and columns of the avatar, and a row without a state mark on the desktop.

## Not covered

- The phone row says the last message, not the step the Bot is at: there is no such data yet.

## Corresponding check rules

- Rules [M3](../rules/main-window.md), [T4 and T7](../rules/phone.md) and [state marks](../rules/words-and-marks.md#state-marks). `contexts/bots/src/bots.test.ts` checks the pattern, `crates/sigo-bots` what counts as working. The look is checked by eye.
