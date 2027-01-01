---
id: 0249
title: "Chat on the phone has room, and a Bot talks in bubbles"
group: Chat (decided 2026-12-30)
date: 2026-12-30
---

# 0249 Chat on the phone has room, and a Bot talks in bubbles

> Amended by [0272](./0272-every-message-to-a-bot-has-an-outcome.md) (2027-01-01): `Seen` stands only under a message that was sent while the Bot works, on every platform.

The owner found Chat on the phone cramped at both sides and many grounds too gray,
in the settings of a Bot too. It should feel relaxed and ask nothing of the person.

- **Room.** In the Chat of an agent the text stands 28pt from both edges, the card
  and the field at the bottom 20pt, and 20pt lie between two paragraphs. The owner
  picked 28pt over 24pt, which changed almost no line.
- **Lighter grounds.** In the light theme every translucent fill of the phone is a
  step lighter. What the person sent, code and tables in a chat all lie on
  `surface-card-plain`, which is lighter too and no longer blue.
- **An agent's replies have no ground**: they are long, with lists, code and tables.
- **A Bot's conversation is one of messages.** What the owner wrote is
  `fill-primary`, what the Bot says is `surface-card-plain`, both 20pt from the
  edges. An outline and two grays were drawn as well; black against light gray says
  at once who speaks. Settled decisions and the line about now have no
  ground and start where the words in a bubble start.
- **`Seen`** stands under the newest message once the Bot has begun with it, and goes
  with its first word or step. It is not `Read`, which in a chat means a file.
  A message that waits for its turn has no `Seen`.
- **Tasks and Settings of a Bot keep their boxes and the lines between rows**, on the
  lighter ground. Rows without either were drawn; the owner found the old form good
  once its color was lighter. The Task card in the conversation stays too.
- **Working on the phone is the braille spinner of the desktop**
  ([0008](./0008-agent-status-colors.md)) in place of the light of 0179 that went up
  and down, so both show the same mark at the same pace.

Phone only. See [IOSChat](../IOSChat.dc.html), [IOSBotChat](../IOSBotChat.dc.html),
state `seen`, and [BotBlocks](../BotBlocks.dc.html).
