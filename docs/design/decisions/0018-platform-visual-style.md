---
id: 0018
title: Visual style per platform
group: Visual
date: 2026-11
---

# 0018 Visual style per platform

## Context

Desktop / Web, iOS and Android each have their own platform conventions.

## Decision

The Desktop / Web shell follows a restrained Linear-style look (from 2026-12-03 replaced by [0055](./0055-desktop-macos-native-style.md) to align with native macOS style); panes are cards (see the pane-card decisions); iOS follows iOS 27 (floating glass tab bar, large titles, inset grouped); Android follows Material 3. Dark mode is primary, with light mode switchable.

### Home bottom navigation (addendum, 2026-11-30)

The Inbox / Spaces bottom navigation adopts the native system tab bar approach (`expo-router/native-tabs`), migrating the navigation container without carrying compatibility constraints from the earlier hand-drawn capsule's size, layout, or styling.

- On iOS, the glass material, selected capsule, press and switch animations, font size, dimensions and layout are left to the system; the "glass backplate + hand-drawn tabs" combination is no longer used.
- iOS icons use SF Symbols; the selected accent color uses the neutral foreground color, and the distinction between selected and unselected is carried by the system capsule. This is a local exception to the brand indigo rule for the home native tab bar.
- Native tab bar configuration: the tab bar does not shrink on scroll (`minimizeBehavior="never"`); iOS does not set a solid tab bar background, and does not hide the material at the scroll edge (`disableTransparentOnScrollEdge`).
- Android uses the system Material 3 bottom navigation; on iOS versions that do not support Liquid Glass, the system's native tab bar is used, and there is no need to keep the old hand-drawn version.

The decisions above apply to the home bottom navigation only.

## Rationale

The original README did not list a rationale separately.

Home bottom navigation addendum: merely replacing the glass backplate does not yield full native system interaction. The native tab bar takes on material, selected state and motion as a whole, avoiding item-by-item imitation of the system look.

## Superseded decisions

None.

The home bottom navigation no longer needs to keep its existing fixed size, hand-drawn selected capsule, and indigo selected state; component specs are updated with the implementation, the original board is pending sync, and this addendum takes precedence.

## Corresponding check rules

Home navigation is checked by `HomeTabBar.test.tsx` for system material configuration, badges, tab selection sync and deep-link boundaries; `FormScrollView.test.tsx` checks bottom spacing. Native effects and switching behavior are evidenced through mobile acceptance.
