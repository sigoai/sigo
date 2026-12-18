---
id: 0107
title: "Chat images for a Chat bridge: sent as image content when the agent takes images, greyed out with the reason when it does not"
group: Chat view (decided 2026-12-10)
date: 2026-12-10
---

# 0107 Chat images for a Chat bridge: sent as image content when the agent takes images, greyed out with the reason when it does not

> Superseded by [ADR-0086](../../adr/0086-chat-view-over-the-agents-own-program.md) (2026-12-17): the Chat bridge is removed. Images go into every agent terminal as file paths ([0090](./0090-chat-composer-files-and-images.md)).

## Background

An image pasted into Chat on a transcript terminal is saved next to the terminal and its path goes in front of the message, as terminal image paste does ([0090](./0090-chat-composer-files-and-images.md), [ADR-0027](../../adr/0027-terminal-image-paste.md)). A Chat bridge ([ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md)) talks to its agent over ACP, which carries images as content in a prompt, but only for an agent that declares image input in `initialize`. Boards [ChatComposer](../ChatComposer.dc.html), [IOSChat](../IOSChat.dc.html).

## Decision

- **The agent takes images**: the composer works as for any terminal. The upload goes to the bridge instead of the terminal's folder, and the composer puts `[Image 1]` in front of the message instead of a path. The message carries each image it names as image content, ahead of its text.
- **The agent does not**: Attach image stays in the `+` menu, greyed out, with `This agent doesn't take images in Chat.` under it. A pasted or dropped image is not attached, and the same sentence shows as a toast. On the phone the attach button is greyed out the same way, and tapping it shows the sentence.

## Rationale

Keeping the item visible but greyed tells the user that images exist in Chat and why this terminal cannot take them, instead of leaving them to guess from a missing item. `[Image 1]` follows Claude Code's own stand-in for a pasted image, so the user's message reads the same in Chat and in the agent.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
