---
id: 0190
title: "One row per computer: a reinstall takes over its row, two running ones are asked about, and development instances are apart"
group: Settings (decided 2026-12-10)
date: 2026-12-24
---

# 0190 One row per computer: a reinstall takes over its row, two running ones are asked about, and development instances are apart

> 2026-12-24. The rules are [ADR-0100](../../adr/0100-one-installed-environment-per-computer.md), accepted by the owner. Boards: [DeskDevices](../DeskDevices.dc.html) (`view` = `development`, `updateBy`, `listedTwice`, `notInAccount`, and the `replace` axis) and [IOSSpaces](../IOSSpaces.dc.html) (`offlineMenu`, `remove`, `removeFailed`).

## Background

The phone listed one Mac twice under one name. Both rows were offline, nothing told them apart, and the phone could remove neither.

## Decision

- **A reinstall says nothing.** When the earlier Sigo on that computer is offline, the new one takes its row and its name. There is no question and no notice.
- **Two that run are asked about, on the computer itself.** The Devices page starts with one sentence and one button. Both buttons open the same dialog, `Replace MacBook Pro 2?`, which names the other row.
  - `This computer is listed twice`, with `Keep this one…`: both are in the account.
  - `This computer is not in your account`, with `Use this one…`: another Sigo holds the place, because it was there first or because it took over.
- **It is found without looking for it.** Signing in on a computer whose place is taken opens this page. A computer that lost its place says so once in a notice of the main window, with `Open Settings`. Terminals on it go on working.
- **Development instances are a group of their own**, `Development`, under `Computers` in Settings on Desktop and Web. The name carries the worktree: `MacBook Pro (main)`. The group is there only when it has a row, and an offline one is removed like any computer. Release apps show them nowhere else.
- **A computer that must be updated** shows `Update Sigo by Jan 24` in place of its state.
- **The phone removes an offline computer** from the dots beside its name on Computers, with the words of [0103](./0103-remove-offline-computers.md) in the system's alert. A computer that is online has no dots.
- **No two rows have the same name.** The later one gets a number.

## Rationale

A person thinks of a computer as one thing, so a question about "the old one" is only fair when both really run. It is asked where the answer is known: at that computer.

## Rejected alternatives

- **Asking on every reinstall.** The old one is gone, so there is nothing to choose.
- **Showing when each row was last online in the phone's filter.** It explains the duplicate instead of removing it, and [0177](./0177-the-phone-follows-the-same-line.md) has no filter.
- **Development instances on the phone's Computers tab with a label.** They are noise for everyone but their developer, who has a development build.

## Superseded old decisions

[0103](./0103-remove-offline-computers.md): removing is no longer only on Desktop and Web, and the `environment_taken` text about an old record of this computer is replaced by the two sentences above. The text about another account stays.

## Corresponding check rules

Pending check: none yet; relies on design review.
