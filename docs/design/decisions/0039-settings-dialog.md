---
id: 0039
title: Settings is a dialog stacked over the workbench
group: Settings (decided 2026-11-29)
date: 2026-11-29
---

# 0039 Settings is a dialog stacked over the workbench

> [Decision 0156](./0156-macos-settings-window.md) supersedes the macOS Desktop presentation. This decision still describes browser Settings.

## Background

Settings used to be a full page: a left navigation with a "Back to workbench" link, and content on the right. Opening settings took you away from the workbench, so terminals and agents were out of sight. Changing the theme or font size also meant you could not see how it looked on the workbench. The reference agent tools and terminals (Kero, Herdr, the Claude desktop app) all present settings as a large dialog stacked over the main UI.

## Decision

- Desktop and Web settings is a dialog stacked over the workbench: 960 × 680 (no taller than the viewport minus 64), corner radius 12, `elevation-modal`, with `fill-scrim` behind it.
- The dialog background uses `surface-ground`, not `surface-card`. The content area keeps the settings page's grouped cards (`surface-card`), and those cards need to sit on the ground to stand out.
- Left column is 208 wide: the title "Settings" at the top, with DeskSettingsNav below it and a `line-hair` on the right edge. The right column's top row holds the section name and a close button, with a `line-hair` below. The content area scrolls on its own, with a maximum width of 720.
- No "Back to workbench" link. Ways to close: Esc, clicking the scrim, the close button, or browser back.
- The address uses `?settings=<section>`, with the path unchanged. Refresh and deep links return to the same section; closing returns to the original page. Switching sections inside the dialog does not add history entries.
- Changes take effect immediately. There is no save button.
- On narrow screens (< sm), the dialog fills the viewport and the left column becomes a single top row: the title above, with the navigation laid out horizontally. On the phone, settings stays the native settings page (IOSSettings) and is not affected by this decision.
- No dialog opens another dialog; secondary content expands within the right column.

## Rationale

Settings is a temporary action. Stacked over the workbench, the user does not leave where they are, and closing returns them to where they were. Appearance changes apply immediately to the workbench behind, which works as a live preview. An address can open a section directly, so the command palette, bottom bar, and error prompts can all deep-link into it.

## Superseded old decisions

The full-page settings (the README's "shared components and board conventions" section originally described the settings board: a left DeskSettingsNav with a back link, and the right content area on `surface-ground`).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
