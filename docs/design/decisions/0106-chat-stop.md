---
id: 0106
title: "Chat Stop: Stop takes the Send slot while the agent works and the draft is empty, and a stopped turn ends with Stopped"
group: Chat view (decided 2026-12-10)
date: 2026-12-10
---

# 0106 Chat Stop: Stop takes the Send slot while the agent works and the draft is empty, and a stopped turn ends with Stopped

## Background

Chat can type into the agent but could not stop it, so a turn going the wrong way meant switching to the terminal and pressing Esc. Core 0.1.23 has `interrupt`. It presses the program's own stop key (Esc for Claude Code and Codex), encodes it the way the program asked for, and reports whether the program left `working`. No board draws Stop. Boards [ChatComposer](../ChatComposer.dc.html), [IOSChat](../IOSChat.dc.html).

## Decision

- **Where**: while core reports the agent `working` (the same signal as the running strip, [0093](./0093-chat-running-strip.md)) and the draft is empty, the Send slot shows Stop. It is the same 32px capsule in `fill-primary`, with a filled square. Typing brings Send back, so a message can still go to a working agent as before. On the phone, the composer's existing Stop takes Send's place: the 48px circle beside the pill, as in Bot chat.
- **While stopping**: the slot shows a spinner labelled `Stopping` and takes no second press until core answers.
- **Did not stop**: core pressed the key but the agent kept working, or Stop could not reach it. Chat says why (`Stop didn't take effect: the agent is still working.`) and offers `Open in terminal`: a toast action on web, the Callout's action on the phone.
- **Stopped**: the turn ends with a quiet `Stopped` notice row (the `stopped` tone of [0089](./0089-chat-message-blocks.md)), whether it was stopped from Chat or in the terminal. Claude Code's partial reply stays above it. Codex records no partial reply, so its stopped turn shows only the notice.
- **Words**: `Stop` and `Stopped`, never `Interrupted`, which names a terminal lost to a restart (GLOSSARY).
- **Chat bridge**: the bridge stops its agent's turn itself, through ACP `session/cancel` (SIGO-512), since core's stop key for it would end the bridge. In the bridge's terminal view, Esc or Ctrl+C while the agent works does the same, so core's `interrupt` and Quick reply work there too.

## Rationale

An empty draft has nothing to send, so while the agent works the Send slot is free for the one action that matters then. This is the pattern agent apps use, and it needs no new control. Stop shares Send's input ownership but never resizes the PTY, like a Chat message.

## Superseded old decisions

None. Complements [0093](./0093-chat-running-strip.md) and [0089](./0089-chat-message-blocks.md).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
