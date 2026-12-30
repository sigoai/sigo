---
component: apps/mobile/src/ui/patterns/terminal-key-bar/TerminalKeyBar.tsx#TerminalKeyBar
---

# TerminalKeyBar

The key bar at the bottom of the mobile terminal page, on phone and iPad ([IOSTerminal](../../../../../../docs/design/IOSTerminal.dc.html), decision [0200](../../../../../../docs/design/decisions/0200-terminal-input-like-herdr.md)). It reports the pressed key; the caller encodes it, owns the Ctrl and Alt locks, and decides about control and connection.

## Structure

- Root: one 48pt row, two glass capsules 8pt apart with a 0.5pt `line-glass` border.
- Keys capsule: a sideways pager with one page per `TERMINAL_KEY_PAGES` entry, six equal [KeyCap](../../primitives/key-cap/KeyCap.spec.md) slots with 6pt at both ends, and 3pt page dots 5pt above the bottom edge. One page has no dots. From 760 of width all keys stand in one row.
- Actions capsule: Enter (`accent` glyph), the keyboard button and the message box button, 44 x 48 each, with 0.5pt rules between them.
- Arrow pad ([TerminalArrowPad](./TerminalArrowPad.tsx)): a 244pt `surface-float` bubble, radius 28, with four 70 x 54 `accent-dim` keys and a tail at the arrows key. The host lays it over the page. It is not a modal, which would close the keyboard.

## Variants

- iOS 26 and later use Liquid Glass; older iOS and Android use solid `surface-float`.

## States

- `modifiers`: a locked key is `accent` on `accent-dim`.
- `arrowsOpen`: the arrows key looks locked while its bubble is open.
- `enter`: shown while neither the keyboard nor the message box offers Return or Send.
- `keyboardUp`, `messageBoxOpen`: change the label (and the keyboard glyph) to what the button does next.
- `disabled`: keys and Enter are at 40% and send nothing. The other two buttons keep working.
- Holding a page key or an arrow repeats every 70ms after 350ms, until it is released or the app leaves the foreground.

## Props mapping

| Board                        | Code                     | Notes                                   |
| ---------------------------- | ------------------------ | --------------------------------------- |
| `state=page2` / `page3`      | swipe                    | The page is the pager's own state       |
| `state=ctrl`                 | `modifiers`              |                                         |
| `state=arrows`               | `arrowsOpen`, `onArrows` | `onArrows` gets the center of the key   |
| `state=typing`               | `keyboardUp`             |                                         |
| `state=message` and the rest | `messageBoxOpen`         |                                         |
| `theme`                      | theme tokens             | Through `useThemeColors` and NativeWind |

## Tokens

- `fg`: glyphs and the current dot
- `accent`, `accent-dim`: Enter, locked keys, arrow pad keys
- `fill-key-active`: pressed key, other dots
- `line`, `line-glass`: rules and capsule borders
- `surface-float`: glass fallback and arrow pad

## Accessibility

- The keys capsule is a `toolbar` (`Terminal keys, page N of 3`, or `Terminal keys` in one row). Every key is a `button` with a spoken name (`Escape`, `Control C`, `Page up`); locked keys report `selected`.
- The message box button reports `expanded`.
- The arrow pad is a `toolbar`; the area around it is a button named `Close arrow keys`.

## Do not

- Do not encode keys, check control or keep keys for later here.
- Do not hide the bar or move it when the message box opens.
- Do not write literal colors; use icons instead of emoji.
