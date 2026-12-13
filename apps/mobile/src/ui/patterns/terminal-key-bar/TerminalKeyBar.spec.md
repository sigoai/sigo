---
component: apps/mobile/src/ui/patterns/terminal-key-bar/TerminalKeyBar.tsx#TerminalKeyBar
---

# TerminalKeyBar (iOS)

Permanent terminal key bar at the bottom of the mobile terminal screen, below the message box and directly above the keyboard in both ways of typing ([IOSTerminal](../../../../../../docs/design/IOSTerminal.dc.html), decisions [0128](../../../../../../docs/design/decisions/0128-mobile-terminal-message-box-first.md) and [0129](../../../../../../docs/design/decisions/0129-mobile-terminal-input-implementation.md) section 4). Pressing a key emits encoded terminal bytes to the caller, which owns implicit control transfer and transmission.

## Structure

- Root: horizontal items centered vertically with gap 8. With `inputSwitch` (phone terminal page): a 50 × 50 circular glass input switch, then the glass capsule key bar, as on the board. Without it: the capsule key bar and a 50 × 50 circular glass Return key on the right.
- Input switch: `Type in terminal` (keyboard glyph) in the message box, `Use message box` (text-cursor glyph) in direct typing; the glyph fades in over `motionDurations.inputSwitch` (instant under Reduce Motion). It never needs control, so it stays enabled while keys are `disabled`.
- Key bar: height 84, capsule radius, 0.5pt `line-glass` border, horizontal padding 8; two stacked rows—row 1 has six 36pt keys plus the directional pad, row 2 is a 44pt full-width page switcher button (3 dots + right chevron).
- Keys: 36pt tall, min width 36pt, monospace; `fill-key` at rest, `fill-key-active` when pressed or modifier-latched; hit target expanded to 44pt via `hitSlopFor(36)`.
- Directional control: 36pt circle on `fill-key` with 4-way arrow icon; tap edges or press-and-drag to send arrow keys (`hitSlopFor(36)` to 44pt, `fill-key-active` while dragging).
- Page switcher: 44pt full-width row with page dots and trailing chevron; tapping advances to the next page.
- Return key: 50pt glass circle with an `accent` return glyph.

## Variants

- There is no show/hide toggle: the bar is always shown on the phone terminal page while observing (0129 section 4). Keys always go to the terminal, also while the message box holds a draft.
- Android shares the component, falling back from glass to opaque `surface-float`.

## States

- `mode`: observe / control
- `disabled`: false / true
- `modes.applicationCursorKeys`: false / true (DECCKM)
- `modes.kittyKeyboardFlags`: 0 / non-zero (kitty keyboard protocol)

When `disabled`, all keys and Return dim and emit nothing; the directional pad remains readable but inactive. Latched modifiers apply to the next key or arrow press and release automatically; paging, collapsing, or backgrounding the app clears modifiers and key repeat.

## Props mapping

| Board   | Code          | Notes                                                                             |
| ------- | ------------- | --------------------------------------------------------------------------------- |
| `input` | `inputSwitch` | `way` is the current way of typing; the label names the way it switches to        |
| `keys`  | 3 pages       | Board shows 5 keys on page 1; code provides 3 pages / 18 keys (control & symbols) |
| `glyph` | `glyph`       | Keycap glyph                                                                      |
| `press` | `onKeys`      | Emits encoded terminal bytes to caller                                            |
| `theme` | theme tokens  | Dark/light switches automatically via `useThemeColors` and NativeWind tokens      |

Code also accepts `disabled` when the terminal is not ready or unavailable.

## Tokens

- `fill-key`: keycap and directional pad fill
- `fill-key-active`: pressed key, latched modifier, inactive page dots
- `fg`: keycap glyphs and directional icon
- `fg-muted`: active page dot
- `line-glass`: key bar and Return key border
- `surface-float`: glass fallback on Android and iOS < 26
- `accent`: Return key glyph
- `font-mono`: keycap typography

## Accessibility

- Key bar has `toolbar` role (`Terminal keys, page N of 3`); page switcher is a 44pt `button` announcing `Terminal keys page N of 3, tap to switch to page N+1`.
- Each key is a `button` with an action label (`Send Esc`, `Send Tab`, `Send Control C`, `Send Backspace`); modifier keys announce `Ctrl modifier` / `Alt modifier` and expose `selected` when latched.
- Directional pad is a `button` (`Arrow keys`) exposing Up/Down/Left/Right accessibility actions and hint `Tap an edge or press and drag`.
- Return key is a standalone `button` (`Return`).
- Input switch is a `button` labeled with the way it switches to.

## Do not

- Do not issue network requests or check control generations; only pass bytes to the caller.
- Do not buffer keypresses while offline or replay them on reconnect.
- Do not infer or highlight TUI menu options.
- Do not write literal colors; use SVG/icon glyphs instead of emoji.

## Deviations

- Board page 1 shows 5 keys (`esc / ctrl / alt / tab / ⇧tab`); code adds Backspace for 6 keys per page across 3 pages (18 keys total) covering common control and symbol inputs (SIGO-206).
- Keys use `KeyCap`'s `fill-key` surface instead of transparent keycaps while the directional pad and Return keep glass material (SIGO-206).
- Bar height is 84pt (board 50pt) with a 44pt page-switcher row and trailing chevron to meet `MIN_HIT_TARGET` (SIGO-206).
- With `inputSwitch` the trailing Return key is left out to match the board and fit six keys on a phone (SIGO-717). Enter comes from the keyboard Return key in direct typing and from Send with an empty message box.
