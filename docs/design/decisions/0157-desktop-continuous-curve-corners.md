---
id: 0157
title: "Desktop rounded surfaces use continuous-curve corners (corner-squircle)"
group: Visual (decided 2026-12-20)
date: 2026-12-20
---

# 0157 Desktop continuous-curve corners (corner-squircle)

> 2026-12-20. Visual geometry decision for the native macOS Desktop workbench ([ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md), `SIGO-1101` / `SIGO-1114`).

## Background

macOS AppKit windows, sheets, cards, and controls use Apple's continuous-curve (`CALayerCornerCurveContinuous` / squircle) corner geometry rather than circular arcs. Existing design boards and CSS stylesheets draw circular `border-radius` because standard CSS had no portable squircle primitive, leaving a visible mismatch between Sigo's 16px pane cards, 12px dialogs, and native macOS window chrome.

## Decision

- On macOS Desktop (NSH), rounded surfaces apply continuous-curve corners (`corner-squircle`) while keeping the existing radius token values unchanged:
  - Pane cards (`--radius-panel`, 16px)
  - Modal dialogs, sheets, and floating menus (`--radius-card`, 12px)
  - Sidebar rows, buttons, and inputs (`--radius-row`)
  - Space letter tiles (`--radius-tile`)
  - Tabs and pills (`--radius-capsule`)
  - Inner highlights and menu items (`--radius-inner`)
- Existing token names and numeric pixel values in `packages/design-tokens` do not change.
- Browser Web continues to use standard CSS `border-radius`; iOS already uses continuous-curve corners natively.

## Rationale

Matching Apple's continuous corner curve aligns Sigo's 16px pane cards and 12px dialogs with macOS window corners and native controls at zero token churn and zero runtime cost on Core Animation layers.

## Superseded old decisions

None. Refines corner curvature for native macOS Desktop while keeping all radius tokens from [Decision 0022](./0022-pane-card-geometry.md) and [Decision 0039](./0039-settings-in-a-modal-dialog.md).

## Corresponding check rules

- `pnpm tokens:check` verifies desktop theme generation stays in sync with `packages/design-tokens`.
- Desktop visual conformance (`pnpm design:conformance`) verifies pane cards and dialogs at 1440x900 @2x.
