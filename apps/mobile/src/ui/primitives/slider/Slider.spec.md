---
component: apps/mobile/src/ui/primitives/slider/Slider.tsx#Slider
---

# Slider

A whole number from a small range, such as the text size of the terminal. Board [IOSSettings](../../../../../../docs/design/IOSSettings.dc.html), state `appearance`.

## Structure

- iOS: the system's slider, 44 high.
- Android: the slider of Material 3, 48 high: a rail of 16, cut open around a knob of 4 by 40.

## Variants

None.

## States

- Dragging moves the knob with the finger; the value changes only when it reaches the next whole number.

## Props mapping

| Prop                  | Behavior                                             |
| --------------------- | ---------------------------------------------------- |
| `value`, `min`, `max` | The number and its range                             |
| `onChange`            | Whole numbers, only when the number changes          |
| `width`               | 150 by default; the row beside it holds the number   |
| `accessibilityLabel`  | Required, because the control has no text of its own |

## Tokens

- `fg`: the chosen part of the rail on iOS
- `accent`, `fill-strong`: the chosen part with the knob, and the rest, on Android

## Accessibility

- An adjustable control with its value; a swipe up or down changes it by one.

## Do not

- Do not use it for a value that a person has to hit exactly in a long range.
- Do not leave the number out of the row: the slider does not show it.
