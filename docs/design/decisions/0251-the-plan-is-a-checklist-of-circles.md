---
id: 0251
title: "The plan of an agent is a checklist of circles that leads with the step in progress"
group: Chat (decided 2026-12-30)
date: 2026-12-30
---

# 0251 The plan of an agent is a checklist of circles that leads with the step in progress

The closed line began with a number, and what the agent works on stood behind it in
gray. In the open list, finished steps and steps that wait had the same color. The
owner compared a change of emphasis, circles and a bar in segments, and chose the
circles.

- **Closed**, the line is a ring that turns, the step in progress in `fg` at 500, and
  at its end `2 of 4` and the arrow. Between two steps it is `Plan` without a ring.
- **Open**, the line is `Plan`, and each step has a mark: a filled circle with a check
  for done, a ring that turns for the step in progress, an empty ring for one that
  waits. Done recedes to `fg-subtle` (`fg-muted` on the phone, rule T13), and the step
  in progress is at 500 with its time beside it.
- **Work in the background** has the same marks. `Failed` keeps its red word.
- With reduced motion the ring stands still.

This amends [0199](./0199-one-card-at-the-bottom-of-a-chat.md) for these lists only: they
have a spinner, and the count stands at the end of the line. What runs now in the text
of the conversation is still words without a mark.

Desktop and phone. See [ChatThread](../ChatThread.dc.html), states `working`, `plan` and
`agents`, and [IOSChat](../IOSChat.dc.html), states `plan` and `agents`.
