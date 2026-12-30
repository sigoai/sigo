---
id: 0186
title: "An empty sidebar says what goes where, and each group has one way on"
group: Main window (decided 2026-12-24)
date: 2026-12-24
---

# 0186 An empty sidebar says what goes where, and each group has one way on

> 2026-12-24, decided by the owner on a comparison page. In the real window of the first launch the owner found that the sidebar had no order of importance. Three versions were drawn beside it; the owner chose the one with the least in it. It had no `Bots` while signed out; in the real window the owner missed the group at once, and it is always there.

> Partly superseded by [0254](./0254-the-sidebar-shows-only-what-is-there.md) (2026-12-30): without a Bot, `Bots` holds the empty place of the first one, and no line or `+`.

## Background

- **One action had four places.** The `+` of `Spaces`, the `+` of `This computer`, a row `New Space`, and the button of the page beside it.
- **The first place went to an action that stands elsewhere too.** `Sign in to create Bots` was the first row, and `Sign in` stands at the bottom.
- **The weight was the wrong way round.** Every row was the same gray, so the labels, which do nothing, were the darkest words.

## Decision

- **An empty group is its name, its `+` and one line that says what it holds.** No row repeats the `+`. Bots: `They work while you are away.` Spaces: `The folders you work in.` The line is 12/18 in `fg-subtle`.
- **`Bots` is always there, signed out too**, as `Spaces` is. Bots need an account, so signed out its `+` is `Sign in to create Bots` and opens Account.
- **A computer without Spaces has no row while it is the only one and all is well with it.** Its row comes back with the first Space, with a second computer or a remote machine, and whenever it has something to say, such as `Offline`.
- **Both groups have their place from the start and nothing moves later**: Bots above, Spaces below ([0179](./0179-tabs-on-top-places-and-agents.md)).

## Rationale

On the first launch there is one thing to do, and the page says it with a picture and a button. The sidebar has to say only what will be there: the two things Sigo has, Bots and Spaces, each in its own words.

## Rejected alternatives

- **Spaces first, with `New Space` on a fill.** The sidebar gets an order of its own, but it competes with the button of the page, and the groups change places once there are Bots.
- **The same rows in other grays.** The smallest change, but one action keeps four places.
- **No `Bots` while signed out.** Calmer, but it hides half of what Sigo does from the people who see it for the first time.

## Not covered

- Phone and tablet, whose lists have empty pages of their own.

## Superseded old decisions

- [0080](./0080-no-welcome-sign-in-in-settings.md): `Sign in to create Bots` as a row. It is the name of the `+` now. Sign-in stays in Settings.
- [0179](./0179-tabs-on-top-places-and-agents.md): "a computer always has its `+`" holds for a computer that has a row.

## Corresponding check rules

- Rule [M3](../rules/main-window.md), checked by eye on [DeskStateEmptyWork](../DeskStateEmptyWork.dc.html) (`noSpace`) and [DeskShell](../DeskShell.dc.html) (`bots` `empty` and `signedOut`).
