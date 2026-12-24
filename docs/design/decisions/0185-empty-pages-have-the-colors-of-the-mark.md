---
id: 0185
title: "The picture of an empty page has the colors of the mark, and is larger than its words"
group: Visual (decided 2026-12-24)
date: 2026-12-24
---

# 0185 The picture of an empty page has the colors of the mark, and is larger than its words

> 2026-12-24, decided by the owner on the boards. While making a promo film the owner saw the mark in color next to empty pages in black and white, and asked why. Two versions were drawn on seven pages, in dark and light; the owner chose the one with every dot in color, and asked for a larger picture and smaller words.

## Background

- [0042](./0042-brand-mark-halftone-s.md) made black and white the default of the mark and kept its colors for dark places. [0179](./0179-tabs-on-top-places-and-agents.md) drew the picture of an empty page from the same dots, so it was black and white too.
- [0176](./0176-accent-has-no-hue.md) took the hue out of the accent because the mark carries the brand color. Inside the app the mark hardly appears, so no page showed that color.
- The picture was 112px beside a 22px title, so the words came first.

## Decision

- **Every dot has the color of its direction from the center**, as in the color version of the mark ([BrandColor](../BrandColor.dc.html)): `#5B63F0 → #8B5CF6 → #EC4899 → #22D3EE → #5B63F0`, clockwise from the upper left. The dots of the ground have it at 60%.
- **In dark and in light.** Dots near the shape go towards white in dark (`k · 0.55`) and towards `#111113` in light (`k · 0.35`).
- **The picture is 184px.** On the very first page the mark is 480px with the ground around it, and that ground ends above the title.
- **The words are smaller**: the title 17/24, the line under it 13/20.
- An empty list or menu inside a page still has words only, and a page that could not load has no picture.

## Rationale

An empty page has no status on it that the colors could be mistaken for, and nothing to read that they would disturb. It is the one place in the app with room for the brand.

## Rejected alternatives

- **Color for the shape only, on a gray ground.** On the small pictures it looks the same, and on the first page it is no longer the mark.
- **Color on the first page only.** Most people see that page once.

## Not covered

- Marks that say what works: the dots of a Space, the tail of a folded group and the light of the front tab keep their colors ([0179](./0179-tabs-on-top-places-and-agents.md)).
- Phone and tablet, which have no such picture.
- The Designs page, which is not built yet.

## Superseded old decisions

- [0042](./0042-brand-mark-halftone-s.md): the nebula colors only in dark contexts. It still holds for the mark itself.

## Corresponding check rules

- `packages/brand/src/empty-art.ts` has the dots and colors for both clients. `pnpm brand:generate` writes the files of Desktop from it.
- Rule [M9](../rules/main-window.md), checked by eye. `EmptyArt` is a board of the "Brand ·" group, whose fixed colors the literal color check leaves out.
