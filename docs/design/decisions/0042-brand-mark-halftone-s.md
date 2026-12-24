---
id: 0042
title: The brand mark is a halftone-dot circle S, black-and-white primary version
group: Visual (decided 2026-12-02)
date: 2026-12
---

# 0042 The brand mark is a halftone-dot circle S, with black-and-white as the primary version

> Updated 2026-12-24 by [Decision 0185](./0185-empty-pages-have-the-colors-of-the-mark.md): the picture of an empty page has the nebula colors, in dark and in light.

## Background

Sigo never had an official mark. The desktop used the Electron default icon, the tray used a placeholder ring drawn in code, the Web had no favicon, and the phone had no app icon. On 2026-12-02 the mark was finalized on the design canvas after more than twenty rounds of exploration.

## Decision

The mark is the "halftone-dot circle S": a circular grid of halftone dots, where the dot size fades softly with distance from the S, and the S floats out of the dots. The finalized board is [`BrandHalftone.dc.html`](../BrandHalftone.dc.html) (Brand · Sigo mark (final)). The color version board is [`BrandColor.dc.html`](../BrandColor.dc.html) (Brand · mark nebula color version). Parameters follow the board source. The only implementation in code is `packages/brand`, and per-platform assets are exported from it by `pnpm brand:generate`.

Finalized parameters (24 × 24 unit canvas, center at (12, 12)):

- Geometric S: two circles of radius 3.9 each sweep 270°, with centers at (12, 8.1) and (12, 15.9).
- A 13 × 13 square grid of dots, with grid spacing 20 / 12.
- Contrast 0.55: `fall = 3.8 − 1.5c`, `gamma = 0.95 + 1.1c`, dot radius lower bound `lo = 0.12 − 0.06c`, upper bound `hi = 0.46 + 0.05c` (multiplied by grid spacing); `k = (1 − dS / fall)^gamma`.
- Swirl arms 0.12: the two ends of the S wrap outward in the same direction (from −45° to 115°, radius 5.5 → 8.9, two centrally symmetric arms), `k = max(k, 0.12 · (1 − dArm / 2.4)^gamma)`.
- All dots lie inside a circle of radius 10.5 (distance from dot center to circle center + dot radius ≤ 10.5). Background dots near the edge fade out with `smoothstep((10.5 − dc) / 3.2)`, and dots on the S are essentially unaffected. The main version has 97 dots in total.
- Small-size version (32px and below): hexagonal grid spacing 2.6, keeping only dots within 1.5 of the S (radius 1.05, 21 in total), plus 20 outer-ring dots (radius 0.75) on the 10.5 circle. The outer-ring dot centers lie on 10.5 and extend to 11.25. This is the only exception to "all dots inside the radius-10.5 circle": at small sizes the outer ring is that circle itself, and it still stays within the 24-unit canvas.
- Wordmark: uppercase `SIGO`, JetBrains Mono 600, letter-spacing 0.32em.

Usage:

- **The black-and-white primary version is the default**: black dots on light backgrounds, white dots on dark backgrounds. The menu-bar tray must use a black-and-white template image (macOS tints it to match the menu bar's light or dark appearance). The favicon uses the single-color small-size version and follows the light or dark tab bar.
- **The nebula color version** is used only in dark contexts: app icons (macOS, iOS, Android), apple-touch-icon, launch screens, and the hero section of the official site. Colors are chosen by each dot's direction from the center, going around clockwise from the upper left: `#5B63F0 → #8B5CF6 → #EC4899 → #22D3EE → #5B63F0`. On dark backgrounds, brighten toward white by `k · 0.55`; on light backgrounds, darken toward `#111113` by `k · 0.35`. The small-size version uses the single color `#B9A6FF`.

The brand board depicts the mark itself. Its colors are fixed asset colors that do not follow the light or dark theme, so the "Brand ·" group is not subject to the `design:check` literal color-value check.

## Rationale

The dot grid corresponds to terminal character cells. The S floating out of the dots corresponds to "recognizing the one to pick up among many terminals". The single color works in the menu bar, as a favicon, and in both light and dark interfaces. Color only adds recognizability on dark backgrounds.

Rejected directions: a mascot, glass texture, multi-color blocks, adding eyes to the S, strong contrast (too harsh), excessive gradients (the S becomes unrecognizable), dots scattering outside the circle or stray dots on the edge, and gaps.

## Superseded old decisions

None. The tray's earlier "ring with a center dot" was a placeholder graphic, not a decision.

## Corresponding check rules

`packages/brand` unit tests: the main version has 97 dots, all inside the radius-10.5 circle; the small-size version has 21 + 20 dots; and dot paths and nebula colors match the finalized board character for character.
