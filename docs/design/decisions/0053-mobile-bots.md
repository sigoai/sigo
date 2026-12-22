---
id: 0053
title: "Mobile Bots: third tab, chat list"
group: Bots (decided 2026-12-03)
date: 2026-12-03
---

# 0053 Mobile Bots: a third tab, as a chat list

> Amended by [0174](./0174-options-are-equal-and-answered-where-they-are-read.md) (2026-12-23): only the first card of the Inbox shows options, and `View` is `Review`.

## Background

The phone currently has two bottom tabs, Inbox and Spaces ([0010](./0010-sidebar-inbox-spaces.md), [0018](./0018-platform-visual-style.md)). On the phone, Bots are mainly used in three ways: signing off while away from the desk, dispatching a new task, and checking progress.

## Decision

- **Bottom tabs** change to `Inbox / Bots / Spaces`. The system's native tab bar is still used, and the first screen is still Inbox.
- **The Bots page is a chat list.**
  - Each row shows the avatar, name, last sentence, and time. When something is waiting on the user, an amber count is shown.
  - When a local Bot is offline, its row is grayed out.
  - Swiping left offers only mute and pin ([0014](./0014-swipe-harmless-actions-only.md)).
  - The `+` in the top-right creates a new Bot.
- **The Bot session is full screen.**
  - Tapping the name capsule at the top brings up the home panel. The panel is a sheet with two sizes, half screen and full screen, and its content is "Tasks / Materials" ([0051](./0051-bot-home-and-sidebar.md)).
  - Decision card buttons are enlarged for easier tapping. "Open terminal" enters the existing iOS terminal page.
  - A microphone sits next to the input box: press and hold to speak. The transcribed text goes only into the input box and is not sent automatically. The MVP uses the system dictation.
- **Bot tasks in the Inbox**
  - Question cards carry option buttons directly, consistent with [0036](./0036-mobile-inbox-summary-cards.md).
  - Guardrail cards and delivery cards have only "View". Approval is possible only after entering the full-screen card page.
  - "Handle one by one" includes Bot tasks.
- **Push notifications** fall into four categories: guardrails (time-sensitive notifications), acceptance pending, errors, and questions. On the lock screen, only questions can be answered with quick options ([0013](./0013-quick-reply.md)); the other three can only be opened.
- **Live activity** shows "Bots · N tasks running · M need you". Tapping it opens Inbox's "Needs you".
- **iPad** matches the desktop: the sidebar Bots section, the session, and a collapsible right column. **Android** has the same structure, with components following Material 3.

## Rationale

- A chat list requires no learning, and it is the closest match to how products like Grok are used.
- High-risk approvals happen only on the full-screen card page, so the user sees the evidence before signing off.
- Voice transcription does not send automatically, which prevents noise or recognition errors from directly driving the agent to change code.

## Superseded old decisions

In [0010](./0010-sidebar-inbox-spaces.md), "phone uses Inbox / Spaces bottom tabs" is changed to three tabs, with Bots added.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`IOSBotsList`](../IOSBotsList.dc.html) (including Android), [`IOSBotChat`](../IOSBotChat.dc.html), and [`IOSLockScreen`](../IOSLockScreen.dc.html) (`scene=bots`).
