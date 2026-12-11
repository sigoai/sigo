---
id: 0056
title: Desktop corner radii consolidated into concentric tiers
group: Visual (decided 2026-12-03)
date: 2026-12
---

# 0056 Desktop corner radii consolidated into concentric tiers

> 2026-12-03, decided by the owner: corner radii are unified systematically in the Apple style, and the old tiers are not kept.

## Background

After [0055](./0055-desktop-macos-native-style.md) moved to the macOS style, the web had 9 radius tiers (mark 5, control 6, overlay-item 7, row 10, container 10, group 12, surface 12, pane 14, panel 16), and several places were inconsistent:

- Duplicate tiers: row and container are both 10, and group and surface are both 12.
- Same-kind elements have different radii: dialogs are 16 on the board but 12 in code; cards come in four sizes (16, 14, 12, 10); the sidebar is 16, while the terminal card beside it is 14.
- Block markers do not vary by size and all use 6. A 20px tile and a 32px tile share the same radius, so the large tile looks too square.
- On the boards, values such as `999px`, `20px`, and `24px` are written directly, and the checks cannot catch them. In code, `rounded-control` (6) is used on buttons, input boxes, rows, and tiles alike. The capsule controls required by 0055 were only partly applied.

## Decision

Desktop / Web keeps only the following 7 tiers. Code and boards both use the tokens:

| Tier      | Value | Used for                                                                                                                                          |
| --------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `panel`   | 16    | Floating surfaces in the window: sidebar, main home panel, terminal card, dialog, sheet, command palette                                          |
| `card`    | 12    | Cards and groups within surfaces: content cards, inset grouped, menus, dropdowns, overlays, toast                                                 |
| `row`     | 10    | Rows inside a panel (panel − 6): sidebar rows, list rows, selected light-gray background                                                          |
| `inner`   | 6     | Blocks inside a card (card − 6): menu rows, code blocks, thumbnails, keycaps, inline code                                                         |
| `bubble`  | 24    | Message bubbles and the message input box. For a single line, the browser caps the radius at h/2, making it a capsule; it stays 24 after wrapping |
| `tile`    | 22.5% | Tile markers: Space tiles, icon backgrounds, checkboxes, verification code cells; a ratio of the side length                                      |
| `capsule` | h/2   | Fixed-height controls and round markers: buttons, segmented controls, input boxes, dropdowns, badges, avatars, status dots                        |

Rules:

1. **Concentric**: from the outer layer to the inner layer, the radius minus the padding, uniformly 6. The padding of menus and list groups is also set to 6, so a menu row's radius is 12 − 6 = 6.
2. **Same level, same tier**: peer surfaces that sit side by side or stacked use the same tier, so the terminal card changes to 16, the same as the sidebar. Content cards (Bot decision cards, pause cards) are cards within a surface, so they drop from 16 to 12.
3. **Fixed-height controls use capsules**: buttons no longer offer radius variants (remove Button's `radius` and Badge's `rounded`). Input boxes, dropdowns, tabs, segmented controls, switches, pagination, and calendar date cells all use capsules. Only multi-line text areas (Textarea) use `card`.
4. **Tokens only**: in the theme, first clear Tailwind's default radius tiers (`--radius-*: initial`), so `rounded-lg`, `rounded`, and `rounded-full` have no effect, and only the names in the table above work. `tokens.test.ts` scans `apps/web/src` and reports an error for any radius class not in the table. Desk style boards are checked by the `literal-radii` check of `design:check`, which reports an error for any literal radius written there.

## Rationale

- Apple's radius system is concentric radii plus capsule controls. On macOS and iOS, nested containers step down layer by layer as "outer radius − inner padding", and controls with a fixed height become capsules. Following this rule, every tier can be derived from structure, rather than picking values by feel each time.
- Tile markers use 22.5% as their radius, the same ratio as app icons, so large and small squares look like the same shape. A percentage radius on a square becomes a true circular corner, so one token covers all sizes.
- The names describe the hierarchy (panel, card, row, inner), not component names, so new components can pick a tier by looking at the hierarchy.

## Impact

- Token sources: `WEB_RADIUS`, `TILE_RADIUS`, `CAPSULE_RADIUS`, and `CONCENTRIC_INSET` in `packages/design-tokens/src/rules.ts`. `OVERLAY_ROW_INSET` is removed.
- Component library: migrate all `rounded-*` usages per the table above. Remove the radius variants from Button and Badge. The overlay `panel` variant changes to `card`.
- Boards: all Desk / Web boards switch to the new tokens. The radius section of the base specification board and the Desktop / Web rules are updated in sync. Menu padding changes from 4 / 5 to 6. The terminal area of TerminalViewport and TerminalKeyboardAccess becomes flush to the edges, per the 0055 revision.
- iOS / Android radii (`RADIUS`, `IOS_METRICS`) are outside the scope of this decision. The iOS branch of the shared component board RequestCard temporarily keeps system values, registered as `IOS_BRANCH_LITERALS` in `tooling/design/src/literal-radii.ts`, and will be removed once iOS radii are tokenized.

## Revision

(None)
