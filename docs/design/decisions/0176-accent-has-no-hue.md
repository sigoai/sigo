---
id: 0176
title: "The accent has no hue: it is the text color, the mark carries the brand color, and status is the only color in the chrome"
group: Visual (decided 2026-12-23)
date: 2026-12-23
---

# 0176 The accent has no hue: it is the text color, the mark carries the brand color, and status is the only color in the chrome

> 2026-12-23. The owner found the indigo accent too close to Linear's and asked for a theme color without regard to history. Measured in OKLCH, Sigo's accent sat at hue 275-278 and Linear's at 275-279. Candidates in other hues were drawn (aqua, azure, a signal yellow, lime, orchid, warm neutrals) and three were rendered on real boards. The owner chose the neutral one.

## Background

The accent was indigo on all three platforms ([0017](./0017-brand-accent-indigo.md)). Two later decisions had already taken it out of most of the product without saying so:

- [0170](./0170-one-primary-button-color.md) filled the Desktop and Web primary button with the neutral `fill-primary`.
- [0175](./0175-official-site-home-page.md) drew the official site in black and white, with the night sky and the mark as the only decoration.

Rendering the boards with another accent showed how little was left. Swapping indigo for aqua changed 0.04% of the pixels of `DeskShell`, 0.003% of `DeskTaskList`, 0.002% of `WebHome` and none of `DeskNewTask`. Only the phone still showed it: 2.3% of `IOSInbox` and 6.0% of `IOSPaywall`, where the primary button, the tab selection and the ticks were indigo. So the product had two looks, and the one place the accent was visible was the place it resembled another product.

The status colors already hold red, amber and green, and the terminal brings its own ANSI colors. Any saturated accent competes with one of them.

## Decision

- **The accent is the text color.** `accent` takes the value of `fg` on every platform: `#EDEDEF` / `#18181B` on Desktop and Web, `#FFFFFF` / `#000000` on iOS, `#E4E4E7` / `#1B1B1E` on Android. `fg-on-accent` is the page color under it. `accent-dim` is a wash of the text color (10% / 7% on Desktop and Web, 14% / 7% on iOS, a solid neutral container on Android).
- **The role stays.** `accent`, `fg-on-accent`, `accent-dim`, `fg-on-accent-dim` and `line-focus` keep their names and their uses: links, text actions, the selected tab, ticks, the focus ring, the phone's primary button. Only the value changed, so a later change of value needs no change of code.
- **Clickable text without a container is underlined.** With no hue, color no longer says "this is a link". An inline link or a text action that has no fill, border or icon carries a resting underline. A disclosure carries a chevron.
- **A selected state needs more than the accent.** Selected and unselected differ by a fill, a weight or a bar, never by the accent color against plain text.
- **A switch that is on is green.** `fill-switch-on` is `status-done` on every platform, as it already was on iOS. The thumb is white in every theme and cannot be seen on a neutral track.
- **Android's neutrals lose their violet tint.** The surfaces and text of the Android palette were Material tonal values seeded from indigo. They move to the same cool zinc as the other platforms, at the same lightness.
- **The mark carries the brand color.** The nebula mark and the night sky are where Sigo has color of its own. The chrome has none, so the status colors are the only color in it.

## Rationale

- One look on three platforms. The phone now matches the Desktop workbench and the official site (P3: fewer concepts).
- The status of an agent is the product's main signal. With a neutral chrome, a needs-you dot is the only color near it (P1).
- A flat hue is always somebody's. The mark and the halftone texture are Sigo's alone.
- The official site already shows that a technical feel comes from the sky, the mono labels and the contrast, without a hue.

## What it costs

- The chrome is in the same family as other black-and-white tools. Recognition rests on the mark, the type and the motion.
- Each place where the accent was the only cue had to gain an underline, a fill or a weight. The audit found about ninety such places across Web, Desktop and Mobile.
- Some decorative uses turned gray and were left so: the hero icon tile, the theme thumbnails, the animated mark in the working line, the unread dot.

## Superseded decisions

- [0017](./0017-brand-accent-indigo.md): the brand accent color is indigo.

## Corresponding check rules

- `pnpm tokens:check` covers the values and their contrast.
- Pending check: no lint yet for "clickable text without a container is underlined"; relies on design review.
