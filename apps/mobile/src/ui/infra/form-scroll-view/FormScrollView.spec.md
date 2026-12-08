---
component: apps/mobile/src/ui/infra/form-scroll-view/FormScrollView.tsx#FormScrollView
---

# FormScrollView

Standardizes keyboard interaction in forms and bottom scroll inset clearance on native home tabs.

## Structure

Wraps caller content in a `ScrollView`; when rendered inside a home native tab, appends the system-reported bottom inset at the end so the final action can scroll clear of the tab bar.

## Variants

iOS enables `automaticallyAdjustKeyboardInsets`; Android relies on window and shell keyboard avoidance.

## States

Regular screens and iPad sidebars add no tab-bar inset; home tabs track live system safe-area updates.

## Props mapping

Forwards `ScrollViewProps`, `className`, `contentContainerClassName`, and `ref`; `bottomOffset` preserves the existing contract while the shell owns occlusion handling.

## Tokens

- `surface-canvas`: background supplied by caller `className` or parent screen (component does not override screen background).
- `surface-grouped`: grouped screen background when provided by the parent.

## Accessibility

Preserves native scroll semantics; trailing inset spacer is excluded from screen-reader focus order. Tapping buttons while the keyboard is visible activates on the first tap, and scrolling dismisses the keyboard.

## Do not

- Do not hardcode native tab bar heights.
- Do not append home tab-bar inset padding on regular forms or terminal screens.

## Deviations

No standalone component board; implemented per design decision 0018 and existing form interactions.
