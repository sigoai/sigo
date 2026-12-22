---
id: 0170
title: "One color for the primary button on Desktop and Web: neutral black in light, near white in dark; the accent is for links, selection and focus"
group: Visual (decided 2026-12-22)
date: 2026-12-22
---

# 0170 One color for the primary button on Desktop and Web: neutral black in light, near white in dark; the accent is for links, selection and focus

> 2026-12-22, asked by the owner: "make the primary button color the same everywhere".

## Background

The token `fill-primary` was already described as the fill of the primary button on Web. Chat, Home and `DeskTries` used it, while about eighty buttons on other Desktop and Web boards were filled with `accent`. The same kind of button was black on one page and indigo on the next.

## Decision

- **A primary button is `fill-primary` with `fg-on-primary` text**, on every Desktop and Web board: page and dialog actions, `Create`, `New Task`, `Approve`, `Upgrade`, sign in, the send button, and the filled button in Settings. At most one per form or card.
- **`accent` marks what you can follow or what is chosen**: links, text actions in a row, switches, ticked boxes, the selected choice, focus rings, text cursors, progress, a count on a selection. It never fills a button.
- **A button that destroys something stays `danger`.** Secondary buttons stay `fill-regular`.
- **iOS and Android do not change.** There `fill-primary` resolves to `accent`, as their platforms expect.

## Rationale

A neutral button leaves color to the things that carry meaning: red for what waits, agent and Bot icons, and changes. It also has the strongest contrast in both themes, so the one step that matters is easy to find without being loud.

## Superseded old decisions

- [0143](./0143-settings-forms-clarity.md): "at most one accent button" per form. The rule of one stays; its color is `fill-primary`.
- [0164](./0164-settings-open-list-and-plain-copy.md): "primary (`accent`)" buttons.
- [0017](./0017-brand-accent-indigo.md): `accent` as the fill of buttons, on Desktop and Web only.

## Corresponding check rules

- Pending check: no lint yet; relies on design review. `fg-on-accent` on a Desktop or Web board belongs to a tick, a radio dot or a count, not to a button.
