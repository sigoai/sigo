---
id: 0232
title: "While Command is held, each tab shows the key that goes to it"
group: Main window (decided 2026-12-29)
date: 2026-12-29
---

# 0232 While Command is held, each tab shows the key that goes to it

> 2026-12-29, asked for by the owner.

## Background

- **`⌘1` to `⌘9` went to the tabs, and the tabs did not say so.** One had to know the keys and count the tabs.

## Decision

- **While Command is held alone, the key of a tab stands in place of its agent icon**, in the same 14px: 12px semibold in `fg`. Only `1`, not `⌘1`: the finger is on Command already.
- **Nothing else changes.** No tab moves, and the name, the state and the close button stay.
- **It comes after 250ms without another key, and goes at once.** `⌘C` does not make the tabs flicker. The shortcut itself never waits. Once shown, the keys stay for the whole hold, so one can press several in a row.
- **Shift, Option or Control, another window, another app and an open menu end it.** While the Command palette is open the keys belong to its rows, so the tabs do not show them.
- **The key is the one that works.** It is the place among all tabs, not only those in view. The last of nine or more tabs shows `9`, and the others past the eighth show their icon. A changed shortcut shows its own key when that is Command and one key, else the icon stays.

## Rationale

P1 decides: nobody should count tabs. A key is shown only where it works now (M12), and only while it is of use.

## Rejected alternatives

- **Always in view.** It is noise for most of the day, and stands beside the state for attention.
- **`⌘1` at the right end.** The state and the close button are there, and a tab would have to be wider or hide what needs you.
- **At once.** The strip would flicker with every `⌘C`.

The browser does not have it: there the keys are `⌥⌘1` to `⌥⌘9` ([0192](./0192-web-keys-a-browser-gives-to-the-page.md)).
