---
id: 0063
title: Remove permanent workbench bottom status bar
group: Visual (decided 2026-12-05)
date: 2026-12
---

# 0063 Remove permanent workbench bottom status bar

> 2026-12-05, decided by the owner: remove the 30px bottom status bar from the Desktop / Web workbench shell, and place the few conditional status indicators (`<Device> is observing`, `Directory syncing`, and dev-only instance badge) in an on-demand trailing slot on the right end of the top tab bar.

## Background

[DeskShell](../DeskShell.dc.html) originally placed a permanent 30px status bar across the bottom of the main area showing:

- Online computer count (`1 computer online`)
- Observer presence (`iPhone is observing`, moved down from the top bar in the 2026-12-03 revision of [0055](./0055-desktop-macos-native-style.md))
- Focused terminal `worktree · branch`
- Directory freshness (`Directory syncing`, conditional)
- Dev instance badge (`Dev · <name>`, dev-only)
- Shortcut hints (`⌘J Next needs you`, `⌘K Commands`)

After [0055](./0055-desktop-macos-native-style.md) tightened pane card headers to return vertical rows to terminals and [0058](./0058-sidebar-flat-rail.md) turned the sidebar into a flat, full-height rail, the permanent bottom status bar stood out as visual clutter:

- All four default read-only items duplicate information already visible in the sidebar (`Projects` online dots, selected Project, `Inbox` `⌘J`, `Search` `⌘K`/`⇧⌘P`) and pane headers (`agent · worktree · branch`).
- The 30px empty strip broke the symmetric outer card margin (`6px` on left and right vs `36px` at the bottom) and clashed with the 60px sidebar footer baseline.
- It permanently consumed ~2 terminal lines of vertical space for zero interactive controls.

## Decision

Remove the bottom status bar from the Desktop / Web workbench shell (`DeskShell`).

- **Shell grid**: simplify from three main-area rows (tab bar / pane grid / status bar) to two rows (52px tab bar / pane grid). Pane cards sit with symmetric `6px` (`4px` dense) outer padding on left, right, and bottom.
- **Dropped read-only items**: remove the permanent online-computer counter, duplicate focused-branch label, and duplicate `Next needs you` / `Commands` shortcut hints.
- **On-demand tab-bar trailing slot**: render conditional indicators at the right end of the top tab bar (after the flexible drag spacer), rendering nothing when none are active:
  - **Observer presence** (`Eye` + `<Device> is observing`): shown only while another device is observing a terminal in the active tab or standalone terminal view. Active remote input continues to surface in the target pane header (`<Device> just typed`) and takeover banner.
  - **Directory syncing** (`Directory syncing`): shown while the main-area computer's directory is stale/syncing (in addition to the sidebar computer header's `Syncing` label, keeping it visible when the sidebar is collapsed).
  - **Dev instance badge** (`Dev · <name>`): shown only in local `pnpm dev` runs to distinguish parallel worktree instances; absent from production builds.

## Rationale

- Matches the restraint of native macOS and modern desktop shells ([0055](./0055-desktop-macos-native-style.md), [0058](./0058-sidebar-flat-rail.md)): chrome exists only when it carries non-redundant signal or direct action.
- Reclaims 30px of vertical height for every terminal pane and gives the pane canvas clean, symmetric inset framing.
- Reuses the right side of the top tab bar that [0055](./0055-desktop-macos-native-style.md) already left open for global lightweight status, with zero permanent space cost in normal single-device usage.

## Superseded old decisions

Supersedes the bottom status bar placement in the 2026-12-03 revision of [0055](./0055-desktop-macos-native-style.md) ("'Being viewed' moves from the top bar to after the online count in the bottom bar").

## Corresponding check rules

- Verified by `DeskShell` board generation (`pnpm design:check`), unit tests on `WorkbenchTabStatus`, and Playwright E2E specs (`viewer-presence.spec.ts`, `core-slow-directory.spec.ts`, `desktop.spec.ts`).
