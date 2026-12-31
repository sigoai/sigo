---
id: 0256
title: "A reply looks the same on every device, and an agent and a Bot write alike"
group: Chat (decided 2026-12-31)
date: 2026-12-31
---

# 0256 A reply looks the same on every device, and an agent and a Bot write alike

The owner compared how the Web, Desktop and the phone draw the same Markdown and liked
the Web best. Desktop drew the defaults of its toolkit, and on the phone the Chat of an
agent and the chat of a Bot had two renderers that read the same text differently.

- **Desktop looks as the Web does**: one text size, headings by weight, tables as rows
  with a hairline, quotes set in without a bar, 16px between blocks, code on
  `fill-faint` with the word `Copy`. Chinese has the spacing that browsers give it, in
  all of Desktop.
- **Code in a line has room**: 6px at its sides, on `fill-regular` with round corners.
  On the phone the space is about 5pt, the ground is `fill-strong`, because
  `fill-regular` cannot be seen on black, and the round corners are on iOS only.
- **A divider is a hairline** with the 16px of every block around it, no more.
- **The Web draws formulas**, and tags that only shape text, such as `<kbd>`, `<sub>`
  and `<details>`. Every other tag shows as it was written, and so do prices and
  `Vec<string>`. Desktop did both already, and the phone shows a formula as text.
- **The last message keeps its distance** from the message field in the chat of an
  agent: 40px on the Web and Desktop, which was 24. The chat of a Bot keeps its own.
- **The phone keeps its own sizes**, headings and boxes, which are made for a small
  screen. An agent and a Bot share one renderer there. Only the ground differs: a Bot
  talks in bubbles (0249), so its code and tables lie on `surface-canvas`.

Speed came first. Desktop and the Web only set the options of the renderer they had.
The Web reads HTML only in a reply with a tag, and loads KaTeX with the first formula.
The phone reads Markdown in one pass with its own reader: a library was 6 times slower
on a real reply.

See [ChatBlocks](../ChatBlocks.dc.html), state `markdown`, [IOSChat](../IOSChat.dc.html),
state `blocks`, and [IOSBotChat](../IOSBotChat.dc.html), state `seen`.
