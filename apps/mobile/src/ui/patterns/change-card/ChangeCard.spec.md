---
component: apps/mobile/src/ui/patterns/change-card/ChangeCard.tsx#ChangeHead
---

# ChangeHead, ChangeLines, ChangeText, ChangeCounts, ChangeBones (Mobile)

One changed file on the page of what an agent changed. Board [IOSChanges](../../../../../../docs/design/IOSChanges.dc.html), [design decision 0169](../../../../../../docs/design/decisions/0169-one-main-line-and-home.md) and [0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md).

## Structure

- `ChangeHead`: at least 66 high, `surface-card`, radius 26 (Android 24): the name 17/22 strong, the folder 15/20 in `fg-muted` on one line, the counts or the kind, and a chevron. A tap opens and closes the file.
- `ChangeLines`: under it, mono 13/21: the number in a column at the right edge, the sign, and the line, which wraps. An added line stands on `fill-diff-added`, a removed one on `fill-diff-removed` and without a number. Where lines were left out there is a gap of 14.
- `ChangeText`: a sentence in the place of the lines, or a bone while they are on their way.
- `ChangeCounts`: `+38 −12`; `large` beside the title of the page.
- `ChangeBones`: the title and two cards while the page loads.

## Variants

- `platform=ios`, `platform=android`: radius and weight.

## States

- `open`: the chevron points down, and the lines or the text end the card. Closed, the head is the whole card.

## Props mapping

- `kind` stands for the counts of a file without lines (`Picture`).
- `digits` is the length of the longest number of the file, so its numbers share one column.
- The page gives the lines in pieces, one row of its list each.

## Tokens

- `surface-card`, `fg`, `fg-muted`, `fg-subtle`, `fg-diff-added`, `fg-diff-removed`, `fill-diff-added`, `fill-diff-removed`, `fill-regular`, `fill-faint`.

## Accessibility

- The head says the name, the folder, the counts, and whether it is open.
- A line says `Added`, `Removed` or `Same` with its number, so it does not need the color.

## Do not

- Do not scroll lines sideways or cut them.
- Do not open a file on a page of its own.
