---
component: apps/mobile/src/ui/primitives/segmented/Segmented.tsx#Segmented
---

# Segmented

A horizontal control for mutually exclusive choices on iOS and Android.

## Structure

Equal-width pressable segments sit in one track. Each has a text label and can have a leading icon.

## Variants

Regular segments have a minimum height of 44pt. Compact segments use smaller type, padding, and vertical hit slop.

## States

The current segment uses the selected thumb and stronger text and icon colors. The other segments use muted foreground colors.

## Props mapping

| Prop                                      | Behavior                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------- |
| `options`                                 | Strings are their own labels. Objects provide a value, label, and optional icon name. |
| `value`, `onChange`                       | Controlled selection and the chosen value on press.                                   |
| `small`                                   | Enables the compact size.                                                             |
| `accessibilityRole`, `accessibilityLabel` | Selects the group semantics and names the group.                                      |
| `className`, `testID`                     | Track layout and per-segment test anchors.                                            |

## Tokens

- `fill-segment` and `fill-segment-on` for the track and selected thumb.
- `fg` and `fg-muted` for selected and unselected labels and icons.

## Accessibility

The default is a radio group with a checked state on each option. Tab mode uses a tab list and selected states. Icons are decorative and the text label names each segment.

## Do not

- Use icon-only segments.
- Override the track or thumb appearance from a screen.

## Deviations

None.
