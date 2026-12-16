---
id: 0133
title: "Unified flat Right rail: Bot home moves into DeskShell's right rail with a 44px header, pinned anchor, and full-height narrow overlay"
group: Visual (decided 2026-12-14)
date: 2026-12-14
---

# 0133 Unified flat Right rail: Bot home moves into DeskShell's right rail with a 44px header, pinned anchor, and full-height narrow overlay

> 2026-12-14. Visual and interaction decisions for [ADR-0071](../../adr/0071-unified-contextual-right-rail.md); terms follow GLOSSARY **Right rail** and **Bot home**. Revises [Decision 0051](./0051-bot-home-and-sidebar.md) (Bot home right column) and supersedes the "Bot Home panel is a second card" clause of [Decision 0079](./0079-bot-session-card.md).

## Background

[Decision 0058](./0058-sidebar-flat-rail.md) and [Decision 0081](./0081-files-rail-peek-and-file-pane.md) established a calm desktop hierarchy where the left navigation sidebar and right `Files` rail sit flat on `surface-ground` while the center work area rises as an inset card (`surface-card`). [Decision 0079](./0079-bot-session-card.md) framed the **Bot conversation** as an inset card too, but left **Bot home** as a second card beside it with its own local toggle inside the chat card. Opening Bot home had no animation, shifted the toggle button 340px away from the cursor, conflicted with an open `Files` rail, and crushed narrow windows.

## Decisions

- **One visual depth rule across the workbench.** The center canvas (terminal panes or the **Bot conversation** card) is the elevated `surface-card`. Both flanking rails -- the left navigation sidebar and the right contextual **Right rail** (`Files` on Spaces, **Bot home** on Bots) -- sit flat on `surface-ground` with no outer card border or shadow. Inside **Bot home**, grouped sections (`Tasks`, `Delivery evidence`, `Materials`, `Settings`) keep their `rounded-card bg-fill-regular` containers, which gain clearer hierarchy against `surface-ground`.
- **Single persistent top-right toggle anchor.** Remove the local round `PanelRight` button from the top-right corner of the **Bot conversation** card and remove the redundant `X` close button from **Bot home**. One persistent `RightRailToggleButton` stays pinned at fixed window coordinates (`top: 0; right: 10px; height: 44px`, center `y = 22px`), mirroring the top-left sidebar toggle. Clicking it never shifts the button under the cursor.
- **44px title-line geometry alignment.** Align the **Bot conversation** card's top header and centered Bot name capsule to the same `y = 22px` horizontal centerline as macOS traffic lights, the left sidebar toggle, and the right rail toggle (with `-webkit-app-region: drag` across the empty header space on Desktop). Clicking the centered Bot name capsule toggles the same **Right rail** with identical spring motion.
- **44px flat header for Bot home.** Match `.files-rail-header` (`height: 44px`, right clearance for the pinned `PanelRight` anchor, Desktop window-drag region):
  - **Default Home view**: left shows title `Home` (`13px` semibold), right (immediately left of the pinned anchor) shows the `Settings` gear icon button (`28x28`). Below sits the centered Bot avatar, name, status line, and `Tasks | Materials` segmented toggle.
  - **Settings view**: left shows `<-` Back button + `Settings`; hides the centered Bot identity header so settings sections get full vertical height.
  - **Document editor (`SOUL.md` / `MEMORY.md`)**: left shows `<-` Back button + monospace filename, right (left of the pinned anchor) shows the primary `Save` button; hides the centered Bot identity header so the editor gets full vertical height.
- **Motion, resize, and narrow overlay.** **Bot home** inherits `DeskShell`'s `railEnter` (~240ms) and `railExit` (~185ms) springs, asymmetric opacity + micro-parallax choreography, left-edge drag resize (`280-480px`, default `340px`), keyboard separator resize, and fling-to-close. On medium-narrow desktop and `<=720px` viewports where push mode would shrink the main area below `MIN_STAGE_WIDTH_FOR_PUSH`, the **Right rail** (both `Files` and **Bot home**) opens as a full-height right-anchored overlay drawer (`min(fullWidth, max(240px, 100vw - 48px))`) with a scrim and `Esc` / outside-click dismiss, replacing the former `<=720px` bottom `40dvh` strip.
- **Boards to update.** Update `DeskBotChat.dc.html` (and regenerate `spec.md` / renders) so `panel=tasks`, `panel=materials`, and `panel=settings` render **Bot home** as the flat **Right rail** with the 44px header and pinned top-right anchor.

## Sidebar scrollbar alignment

On desktop and web, the visible thumb of every primary vertical sidebar scrollbar sits flush with its rail's right edge (0px). This covers Bots, Spaces, and Inbox in the left navigation sidebar and the Files tree, Changes list, and Bot home body in the Right rail. In Bot home, align the thumb to the outer rail edge across the card's inset. In the narrow overlay, use the overlay rail's right edge.

Keep the rounded thumb and its vertical end spacing. Content keeps its own padding and the same available width as overflow and scrollbar visibility change. Files and Bot home place their visible thumbs on the same vertical line when switching between them.

## Superseded old decisions

- [Decision 0079](./0079-bot-session-card.md) clause "The Bot Home panel is a second card beside the chat card, with an 8px gap" -- superseded by the unified flat **Right rail**.
- [Decision 0051](./0051-bot-home-and-sidebar.md) standalone `X` close button and always-collapsed non-persisted Bot home right column -- superseded by the pinned top-right anchor and per-profile device persistence.
