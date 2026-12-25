---
component: apps/mobile/src/ui/primitives/key-cap/KeyCap.tsx#KeyCap
---

# KeyCap

One key of the mobile terminal key bar: a bare monospace glyph (or an icon) on the glass of the bar. Used by [TerminalKeyBar](../../patterns/terminal-key-bar/TerminalKeyBar.spec.md).

## Structure

- A 44pt tall slot that shares its row equally, with a 34pt tall face, at most 40pt wide, in the middle.
- The glyph does not scale with the system text size: six keys must fit a phone.

## Variants

- `icon` takes the place of the glyph.

## States

- At rest: no fill.
- Pressed: `fill-key-active`.
- `active` (locked modifier, open arrow pad): `accent` on `accent-dim`.
- `disabled`: 40% and not pressable.

## Props mapping

No board attributes; the interface serves `TerminalKeyBar` and the Gallery.

## Tokens

- `fg`, `accent`: glyph
- `accent-dim`, `fill-key-active`: face
- `font-mono`: glyph font

## Accessibility

- `button`, named by `accessibilityLabel` when the glyph alone is unclear. Reports `selected` when `active` and `disabled`.

## Do not

- Do not give a resting key a fill of its own.
