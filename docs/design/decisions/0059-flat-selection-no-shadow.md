---
id: 0059
title: Selection and focus are flat; no shadow on focused panes or segment thumbs
group: Visual (decided 2026-12-04)
date: 2026-12
---

# 0059 Selection and focus are flat: no shadow on focused panes or segment thumbs

> Superseded in part by [0138](./0138-pane-focus-by-background-only.md) (2026-12-14): the "Pane focus" rule below no longer uses `elevation-rest` or `surface-card` / `surface-card-dim`; pane cards use borderless `surface-pane` / `surface-pane-dim` backgrounds with no hairline or shadow at all. The flat segment-thumb and `elevation-lift` rules remain in effect.

> 2026-12-04, decided by the owner: a focused pane does not lift, and the selected thumb of a segmented control (tabs included) casts no shadow. Contrast with the ground or track does the work, as in herdr and iOS.

## Background

[0023](./0023-pane-focus-by-surface.md) showed focus with a brighter surface plus the `elevation-lift` shadow. [0055](./0055-desktop-macos-native-style.md) and [0039](./0039-settings-dialog.md) drew segmented controls (top tab bar, `Terminal | Chat`, settings segments) with a `surface-float` thumb plus `elevation-rest`, and the top tab bar with `elevation-lift`.

On 2026-12-04 the light `surface-ground` was darkened to `#E8E8EB`, so white pane cards and white thumbs already stand out from the gray behind them. The shadows then added weight without information, and a lifted tab or pane competed with real floating layers (notices, menus).

## Decision

- **Pane focus**: every pane card uses `elevation-rest` (hairline ring, no drop shadow). Focus is shown by surface only: `surface-card` when focused, `surface-card-dim` otherwise. The amber `status-attention-ring` for Needs you is unchanged ([0024](./0024-pane-needs-attention-ring.md)).
- **Segment thumbs**: the selected item of any segmented control or capsule tab track uses `fill-segment-on` with no `box-shadow`. This covers the desktop tab bar, the pane `Terminal | Chat` switch, settings segments, dialog tab switches, and the web `SegmentedToggleGroup` / workbench tabs. `fill-segment-on` is white in light mode and a raised gray (`#2A2A32`) in dark mode, so the thumb stays visible on the track without a ring.
- **`elevation-lift`** stays for true floating surfaces only: work notices, toasts, popovers and similar layers. It is never used for pane cards or segment thumbs.
- **Not covered**: switch knobs (the iOS toggle knob keeps its system shadow) and buttons on a surface keep their own rules.

## Rationale

- herdr and the native iOS / macOS segmented controls separate the selected thumb from the track by fill contrast; the thumb does not float.
- One elevation language: only things that actually sit above the workbench cast shadows.
- `surface-float` (= `surface-popover`) in dark mode is nearly the same as the track, which is why the thumb needed a ring. `fill-segment-on` is the dedicated thumb token and needs none.

## Superseded old decisions

- [0023](./0023-pane-focus-by-surface.md): "the focused card uses a brighter `card` surface with a `lift` shadow" becomes surface only, `rest` for all cards.
- Any board or spec that gives a segment thumb `surface-float` + `elevation-rest` / `elevation-lift` follows this decision instead.

## Corresponding check rules

- Relies on design review and the component tests for `PaneCard`, `SegmentedToggleGroup` and workbench tabs.
