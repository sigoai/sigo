---
component: apps/mobile/src/ui/primitives/key-cap/KeyCap.tsx#KeyCap
---

# KeyCap

Individual key button inside the mobile terminal key bar: `fill-key` background, monospace glyph, and `fill-key-active` fill when pressed or modifier-latched. Consumed by [TerminalKeyBar](../../patterns/terminal-key-bar/TerminalKeyBar.spec.md).

## Structure

- 36pt tall, minimum 36pt wide rounded keycap with 6pt horizontal padding and monospace keyboard typography.
- Hit target expanded to the minimum touch target via `hitSlopFor(36)`.

## Variants

- `active=false / true`: resting vs. pressed or modifier-latched.

## States

- `disabled`: dimmed and non-interactive.
- `active`: applies `fill-key-active` and reports `selected`.

## Props mapping

No board attributes; interface serves `TerminalKeyBar` and the mobile Gallery.

## Tokens

- `fill-key`: resting key fill
- `fill-key-active`: pressed or latched key fill
- `fg`: glyph color
- `font-mono`: monospace glyph font

## Accessibility

- Uses `button` role, defaulting accessibility label to the glyph or an explicit `accessibilityLabel` when ambiguous (e.g., `Ctrl modifier`).
- Reports `selected` when `active` and `disabled` when `disabled`.

## Do not

- Do not embed terminal send logic; invoke callbacks only.
- Do not write literal color values.

## Deviations

None.
