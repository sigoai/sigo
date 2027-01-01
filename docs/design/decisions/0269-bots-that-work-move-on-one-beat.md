---
id: 0269
title: "Bots that work move on one beat"
group: Bots (decided 2027-01-01)
date: 2027-01-01
---

# 0269 Bots that work move on one beat

> 2027-01-01, decided by the owner on comparison pages. All platforms. Boards: [`MarkIcon`](../MarkIcon.dc.html), [`DeskShell`](../DeskShell.dc.html), [`DeskBotChat`](../DeskBotChat.dc.html), [`DeskBotNew`](../DeskBotNew.dc.html), [`IOSBotsList`](../IOSBotsList.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html).

## Background

- **Nobody could see that a Bot works.** Its row on the desktop had no mark, and on the phone the only sign was in the list, for work it had given to an agent. While it wrote an answer, no list said so.
- **Its face was stiff.** Some Bots had strong dots and others were pale all over, and at the size of a row 9 columns of dots ran into each other.
- **Many at once are a mess.** With a moving mark and a spinner in each row, 8 Bots at work are 16 things that move, each in its own time.

## Decision

- **The disc of dots stays the face of a Bot** ([0051](./0051-bot-home-and-sidebar.md), [0052](./0052-bot-create.md)), with the pattern of its seed. It is drawn better: 7 columns up to 24px, 9 below 48px, 11 from there, and every Bot goes the whole way from faint to strong.
- **A Bot that works closes and opens.** Its dots shrink from the edge to its own brightest spot, then grow back to the whole picture. That takes 1.7 seconds, at 30 pictures a second. Then it rests as its still mark.
- **All Bots share one beat of 3 seconds.** A row starts 0.07 seconds after the row above it, at most half a second after the first one. A list reads as one movement that goes down, and then nothing moves.
- **One thing moves in a row.** A Bot row has no spinner while its mark moves, so the right end is for what needs you, for what is done, and for the time. With reduced motion the mark is still and the solid amber dot stands at the right end.
- **Only the mark that stands for the Bot itself moves**: its row in a list and the name of its page. Beside a Task, in a menu, in a card or in the conversation it is still.
- **A Bot works** while it answers in any conversation, and while an agent or another Bot is at something it gave out. A Bot that needs you, is paused or whose computer is offline does not move.
- **The words stay.** On the desktop a Bot row ends with the mark of an agent for needs you and for done, when it has something new. At rest it has none. On the phone a row that works has its line in `fg`, and the line under the name of the Bot says `Working`. Screen readers hear it everywhere.
- **Speed comes before motion.** No JavaScript runs per picture: 26 pictures are drawn once and moved, forward and back, or one native clock drives all marks. Nothing runs when no Bot works or with reduced motion.
- **No light runs through words in a list.** It costs about four times as much as all moving marks of the same list together.
- **The first page of a new Bot** has its mark in 52px, one question, and three ideas as one card.

## Rationale

- P2: the state is on the Bot, where its name is, and nobody has to open it.
- The brightest spot is the Bot's own, so each one opens in its own way, and it can be seen at the size of a sidebar row.
- The eye takes what starts together as one thing. The rest makes the next beat visible and leaves the page quiet to read.
- Measured in WebKit with 12 marks at work: about 2.5% of one core, as much as a wave at 12 pictures a second. Layers of dots that fade cost about 4%.
- Measured in the Desktop window (development build) with 5 Bots at work: 1.3ms for each picture, no late one, and the CPU of the window at about 8% instead of 3%. In the phone app on a simulator (debug build) a mark at work takes 8% of one core, the spinner it replaces 9%, and a still mark 2%.

## Rejected alternatives

- **A wave that always runs through the dots.** It was built first. It never rests, each Bot goes in another direction, and a list of them is restless.
- **Eight new shapes** (blobs with eyes, rings, orbits, bars and others). The owner found them ugly, and one was too close to Grok Bot. There is no face with eyes.
- **A breath of the whole mark, a light that passes, dots written row by row, a tail that runs in a ring.** The first two are quieter and harder to see in a small mark, the last one is a common spinner.
- **A special picture for `Needs you`.** The red mark says it, and what waits stands still.

## Superseded old decisions

- [0051](./0051-bot-home-and-sidebar.md): the size and columns of the avatar, and a row without a state mark on the desktop.

## Not covered

- The phone row says the last message, not the step the Bot is at: there is no such data yet.
- The spinners of agents keep their own clock ([0008](./0008-agent-status-colors.md)).

## Corresponding check rules

- Rules [M3](../rules/main-window.md), [T4, T6 and T7](../rules/phone.md) and [state marks](../rules/words-and-marks.md#state-marks). `contexts/bots/src/bots.test.ts` checks the pictures, `crates/sigo-bots` what counts as working. The look is checked by eye.
