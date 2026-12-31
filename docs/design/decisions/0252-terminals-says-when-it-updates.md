---
id: 0252
title: "Terminals on the phone says when it is updating, and only what is new is bold"
group: Mobile (decided 2026-12-29)
date: 2026-12-30
---

# 0252 Terminals on the phone says when it is updating, and only what is new is bold

> 2026-12-30, asked for by the owner. Built on the phone. Follows [0250](./0250-a-row-on-the-phone-is-one-line.md). Boards: [`PhoneTerminals`](../PhoneTerminals.dc.html) with [`IOSInbox`](../IOSInbox.dc.html) and [`AndroidInbox`](../AndroidInbox.dc.html).

## Background

When the app opens, the list is the one from the last time until the computers answer. Nothing said so, and then groups and times changed by themselves. All names were bold and black, so nothing stood out.

## Decision

- **`Updating…` with a spinner stands beside the title** from 300 ms on, until every computer that the phone connects to by itself has answered (`updating`). It is in the bar, so no row moves when it goes. No dots move meanwhile.
- **After 10 seconds a line says which computer has not answered**, with `Try again` (`updatingLong`).
- **A row opens meanwhile.** The page of its terminal says that it connects. Marks and quick answers wait for the computer.
- **A name is bold only while it needs the person, or while its result was not read** ([0009](./0009-unread-bold-no-dot.md)). Working is regular. An agent at rest and a shell are regular and muted.
- **The name is 16/21 (`callout`), and what follows it 13/18 (`label`).** They were 17 and 15.

## Rejected alternatives

- **Hiding the old list until the computers answer.** It is right most of the time, and an empty page says less.
- **A line above the list.** Every row would jump twice each time the app opens.

## Corresponding check rules

- [Rules: phone and tablet](../rules/phone.md), T3.
