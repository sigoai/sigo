---
id: 0019
title: Icons are inline stroke SVG, not emoji
group: Visual
date: 2026-11
---

# 0019 Icons use inline stroke SVG, not emoji

## Context

Icon style must be consistent; emoji and symbol characters render inconsistently across platforms.

## Decision

Icons use inline stroke SVG, not emoji or symbol characters. Settings uses the standard gear; the account uses a person in a circle.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

None.

## Corresponding check rules

oxlint rule `sigo/no-emoji-icon` (SIGO-147), implemented in `tooling/design-decision-rules.mjs`, set to `error` in `.oxlintrc.json`, and run with the lint step of `pnpm check`; unit tests for bad inputs and exemptions are in `tooling/tests/design-decision-rules.test.mjs`. Checks "icons do not use emoji": emoji in render-layer strings and JSX text (Extended_Pictographic, except ©®™) and ✓✕✗✘ raise an error; comments and keycap glyphs (⏎ ⌘ ⇧ ⌄) are not checked, and user-content data under `emoji` / `reaction` naming is exempt. Scope is the web / mobile / desktop render-layer source (including the component library `ui/`), excluding tests and generated artifacts.
