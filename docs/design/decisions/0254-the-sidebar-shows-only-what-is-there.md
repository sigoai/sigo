---
id: 0254
title: "Agents shows only the states that somebody is in, and the first Bot has an empty place"
group: Main window (decided 2026-12-30)
date: 2026-12-30
---

# 0254 Agents shows only the states that somebody is in, and the first Bot has an empty place

> 2026-12-30, asked for by the owner and confirmed on comparison pages the same day. Desktop.

> Amended by [0272](./0272-the-browser-has-the-desktop-window.md) (2027-01-01): this holds in the browser too.

## Background

- **`Needs you 0` and `Working 0` took two rows to say nothing.** They stayed so that the list would not jump.
- **`They work while you are away.` did not look like a place to start.** The owner found the line ugly, and the way on was only the `+` at the far end of the name.
- **All rows were 1px apart**, the name of a section and a computer alike, so the levels did not show.

## Decision

- **A group of `Agents` shows only while an agent is in it**, whatever its state. The order and the folds stay as in [0231](./0231-agent-groups-fold-only-by-hand.md).
- **Without a Bot, `Bots` holds the empty place of the first one**: a dashed ring with a plus where its face will be, and `New Bot` in `fg-muted`. The whole row is the button and is as high as a Bot. Signed out it leads to signing in.
- **The `+` beside `Bots` comes with the first Bot**, so one action has one place. While Bots are unavailable the `+` stays and the empty place does not show, since nobody knows whether there are Bots.
- **The name of a section stands 6px over its list and 18px under the section before.** Inside a section rows stay 1px apart.

## Rationale

A dashed ring in the place of a face already means that nobody is there yet (`Unassigned`, [words and marks](../rules/words-and-marks.md)). It says empty and the plus says how to fill it, without a sentence and without weight against the selected Space.

## Rejected alternatives

- **A sentence with a button under it.** Clear, but the heaviest thing in the sidebar.
- **A plain plus, or a faint Bot face, before `New Bot`.** Neither looks empty; the face looks like a Bot that is there.
- **A dashed frame around the whole row.** Clearly empty, but it draws the eye before the work does. In a fainter line it cannot be seen in the light theme.
- **States that stay with `0`.** The list then never moves by a row, but it says nothing most of the time.

## Superseded old decisions

- [0186](./0186-an-empty-sidebar-has-one-way-on.md): the line under `Bots`, and its `+` while there is no Bot.
- [0195](./0195-files-and-agents-read-at-a-glance.md) and [0231](./0231-agent-groups-fold-only-by-hand.md): `Needs you`, `Working` and `Idle` stayed with `0`.

## Not covered

- The lines of empty `Spaces` and `Agents`.

## Corresponding check rules

- Rule [M3](../rules/main-window.md), checked by eye on [DeskShell](../DeskShell.dc.html) (`bots` `empty` and `signedOut`). `apps/desktop/src/sidebar/sidebar-model.test.ts` checks the groups, `DeskStateEmptyWork.test.tsx` the empty place.
