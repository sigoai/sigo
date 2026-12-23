---
id: 0017
title: Brand accent color is indigo
group: Visual
date: 2026-11
---

# 0017 Brand accent color is indigo

> Superseded 2026-12-23 by [Decision 0176](./0176-accent-has-no-hue.md): the accent has no hue and takes the value of the text color.
>
> Updated 2026-12-22 by [Decision 0170](./0170-one-primary-button-color.md): on Desktop and Web the primary button is filled with `fill-primary`, not `accent`.

## Context

The three platforms need a unified brand accent color.

## Decision

The brand accent color is indigo, unified across all three platforms: dark `#8B93FF` (dark text on filled buttons), light `#4F57D9`.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

None.

## Corresponding check rules

Pending checks: the color values are owned by `packages/design-tokens`; `tokens:check` already covers value drift (SIGO-130).
