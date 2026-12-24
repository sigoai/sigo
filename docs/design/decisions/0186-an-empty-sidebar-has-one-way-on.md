---
id: 0186
title: "An empty sidebar has one way on, and shows only what can be used"
group: Main window (decided 2026-12-24)
date: 2026-12-24
---

# 0186 An empty sidebar has one way on, and shows only what can be used

> 2026-12-24, decided by the owner on a comparison page. In the real window of the first launch the owner found that the sidebar had no order of importance. Three versions were drawn beside it; the owner chose the one with the least in it.

## Background

- **One action had four places.** The `+` of `Spaces`, the `+` of `This computer`, a row `New Space`, and the button of the page beside it.
- **The first place went to something that does not work yet.** `Sign in to create Bots` stood at the top, and `Sign in` stands at the bottom.
- **The weight was the wrong way round.** Every row was the same gray, so the labels, which do nothing, were the darkest words.

## Decision

- **An empty group is its name, its `+` and one line that says what it holds.** No row repeats the `+`. Bots: `They work while you are away.` Spaces: `The folders you work in.` The line is 12/18 in `fg-subtle`.
- **Signed out there is no `Bots` group**, also when there are Spaces. `Sign in` at the bottom is the way to it.
- **A computer without Spaces has no row while it is the only one and all is well with it.** Its row comes back with the first Space, with a second computer or a remote machine, and whenever it has something to say, such as `Offline`.
- **What comes later takes its own place and nothing moves**: Bots above, Spaces below ([0179](./0179-tabs-on-top-places-and-agents.md)).

## Rationale

On the first launch there is one thing to do, and the page says it with a picture and a button. The sidebar has to say only what will be there. A group that cannot be used teaches nothing in the place where people look first.

## Rejected alternatives

- **Spaces first, with `New Space` on a fill.** The sidebar gets an order of its own, but it competes with the button of the page, and the groups change places once there are Bots.
- **The same rows in other grays.** The smallest change, but what cannot be used stays on top.

## Not covered

- Phone and tablet, whose lists have empty pages of their own.
- Code.

## Superseded old decisions

- [0080](./0080-no-welcome-sign-in-in-settings.md): the `Bots` section with `Sign in to create Bots` in the signed-out window. Sign-in stays in Settings.
- [0179](./0179-tabs-on-top-places-and-agents.md): "a computer always has its `+`" holds for a computer that has a row.

## Corresponding check rules

- Rule [M3](../rules/main-window.md), checked by eye on [DeskStateEmptyWork](../DeskStateEmptyWork.dc.html) (`noSpace`, `noSpaceSignedIn`) and [DeskShell](../DeskShell.dc.html) (`bots` `empty` and `signedOut`).
