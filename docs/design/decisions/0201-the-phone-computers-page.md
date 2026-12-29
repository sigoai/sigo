---
id: 0201
title: "The phone's Computers page: worktrees, Remote machines and loose terminals in the tree, and `+` adds a computer"
group: Mobile (decided 2026-12-25)
date: 2026-12-25
---

# 0201 The phone's Computers page: worktrees, Remote machines and loose terminals in the tree, and `+` adds a computer

> Amended by [0234](./0234-the-phone-starts-with-terminals.md) (2026-12-29): the page is gone; worktrees, Remote machines, the order of the rows and the gray line for a lost connection hold in the sheet that chooses a Space, on the iPad too ([0235](./0235-wide-screens-put-the-list-beside-what-is-open.md)).

> Amended by [0202](./0202-the-phone-spaces-page.md) (2026-12-25): the page is called Spaces, a row leads to its Space and nothing opens in place, and `+` also makes a Space.

> 2026-12-25. The owner asked for the page to match its board and left the open points to be decided by experience first, without regard for what was built. This confirms the Computers page of [0177](./0177-the-phone-follows-the-same-line.md), board [IOSSpaces](../IOSSpaces.dc.html), and settles what that board did not draw (`state=worktrees`). Home, handing something off and the search tab stay open in 0177.

## Background

The board drew computers, Spaces and agents. Real computers also hold worktrees, reach Remote machines, and run terminals that no Space shows. The page before this one had letter tiles, branch names and miniature splits, which say how a Space is laid out, not what happens in it.

## Decision

- **A worktree is a row of its own, indented under its Space**, as on the desktop ([0179](./0179-tabs-on-top-places-and-agents.md)). It has a branch icon, folds like a Space, and stays in view while its Space is folded. Its name is enough; the branch is in the Space. A Space or worktree behind its remote says by how much.
- **A Remote machine is a small heading with a list of its own**, after the Spaces of the computer that reaches it.
- **What no Space shows is one row, `Not in a Space`**, the last of the computer's own list. It starts open only when there is no Space at all.
- **Only agents and programs that report are rows.** A plain shell is a tab of its Space and is found there.
- **Rows keep the order of the tabs.** They never move when a state changes. A folded row shows what it hides.
- **What a person opens or folds stays that way** while the app runs. Until then the first Space with agents is open.
- **`+` opens the ways to add a computer**, the same steps as the empty page. Settings is on the first tab only.
- **A lost connection is one gray line**, not a colored card (`state=reconnecting`). First only the heading says `Reconnecting…`; after 30 seconds in front of the person a sentence with `Try again` joins it. The list stays as it was.
- **The iPad sidebar shows the same tree.**

## Rationale

Away from the desk the question is who needs me and what came of it. A line of text answers it; a drawing of panes does not.

## Rejected alternatives

- **Worktrees folded inside their Space.** An agent that waits in one would be two levels down.
- **The branch under every name.** It repeats the name of most worktrees and doubles the height of the list.
- **Every terminal as a row.** Each Space has idle shells, and they would bury the agents.

## Superseded old decisions

None. The cards, letter tiles and miniature splits of the page before had no decision of their own; the live pane map of a Space ([0061](./0061-mobile-space-detail-look-no-demo.md)) stays.

## Corresponding check rules

Render `IOSSpaces` with `state=worktrees` in light and dark, and compare it with the `SpacesHome` states of the mobile Gallery.
