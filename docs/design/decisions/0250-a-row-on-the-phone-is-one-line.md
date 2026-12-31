---
id: 0250
title: "A row on the phone is one line, without the newest sentence"
group: Mobile (decided 2026-12-29)
date: 2026-12-30
---

# 0250 A row on the phone is one line, without the newest sentence

> 2026-12-30, asked for by the owner and confirmed on the boards; built for the phones the same day. Changes the rows of [0234](./0234-the-phone-starts-with-terminals.md). Boards: [`PhoneTerminals`](../PhoneTerminals.dc.html) with [`IOSInbox`](../IOSInbox.dc.html) and [`AndroidInbox`](../AndroidInbox.dc.html).

## Background

Under each name stood the question, or what the agent said last. The line changed all the time while agents worked, was nearly always cut off, and made every row half as high again. The sidebar of the desktop has never had it.

## Decision

- **A row is one line of 48pt**: the mark, the name, its Space, and at the right the time or the moving dots. The groups, their order and the red dot stay.
- **No newest sentence, no `Thinking`, no `Ready`.** The group says what state an agent is in. What it asks or says is read inside it, one tap away.
- **Where a name alone says too little, muted words follow it in the same line**: what a person asks (`Leen` `Join Payments?`), the start of a comment on a Task, the folder of a shell, and the Bot that looks after an agent.
- **A long name is cut before its Space**, and the time is always whole.

## Rationale

More agents fit on the screen, nothing moves while one looks for a name, and the phone reads like the desktop. The app also no longer has to follow the chat of every agent in the list, only to show one line of it.

## Rejected alternatives

- **Keeping the sentence for agents that need you.** Rows of two heights, and the question is cut off there too.

## Not covered

- Bots keep their sentence: their list is a list of chats ([0234](./0234-the-phone-starts-with-terminals.md)).

## Corresponding check rules

- [Rules: phone and tablet](../rules/phone.md), T3.
