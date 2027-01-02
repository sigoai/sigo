---
status: accepted
---

# The Computer That Owns a Space Owns Its Icon

Date: 2027-01-01. Accepted by the owner on 2027-01-01. Not implemented yet: it ships after the window of [Design Decision 0272](../design/decisions/0272-the-browser-has-the-desktop-window.md), with the next Desktop release.

A Space has a color and a shape that a person can pick ([Design Decision 0181](../design/decisions/0181-every-row-can-be-renamed-closed-and-ended.md)). Desktop keeps the pick in its own storage on that Mac, and derives every other icon from the place of the Space in the list. Web can read neither, so it derives its own. The same Space looks different on two clients, and an icon that nobody picked changes when a Space before it is closed.

## Decision

- **The Environment of a Space owns its icon (P2).** It assigns a color and a shape when the Space is made, and keeps what a person picks. A Space that exists already gets its icon once, when the Environment first supports this.
- **Clients show what they are told.** No client derives an icon from the order of a list, and none keeps a pick of its own.
- **Desktop migrates the picks it has, once (P4).** It hands each pick to the Environment of that Space. When several Macs picked differently, the first migration wins. A migrated pick replaces an assigned icon and never one that a person picked.
- **This raises the Environment protocol version** ([ADR-0108](./0108-one-answer-to-compatibility.md)), so it ships with the next Desktop release, and Web and Mobile follow that release. Until then a picked color can differ on Web.

## Considered options

- **Keep it on each client and sync through the account.** Rejected: a Space is private to its Environment, and the Service would learn about Spaces.
- **Derive the icon from the ID of the Space.** It needs no protocol change and is the same everywhere, but it loses the picks, and neighbors can look alike.
- **The newest pick wins in the migration.** Desktop stored no time with a pick, so there is nothing to compare.
- **Ship it together with the window.** Rejected: the window needs no protocol change and would wait for a Desktop release.

## Consequences

- An icon is stable: closing or moving another Space does not change it.
- Two Macs that picked differently see one of the two picks afterwards, and a person can pick again.
- A Mac keeps its stored picks for an Environment it has not reached yet, and deletes each one after the handover.
