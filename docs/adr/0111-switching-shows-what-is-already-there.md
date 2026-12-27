---
status: accepted
---

# Switching Shows What Is Already There

Date: 2026-12-26. The owner left the decisions to the principles of [ADR-0091](./0091-engineering-principles.md) and asked for the best experience and speed without regard for the present structure. Amends [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): section 4 (hidden panes) and gate 9 (switching tabs).

A click on a tab, a Space or an agent in the Desktop app showed its content 206 to 224 ms after the mouse button went down. The same click in Herdr took 62 to 64 ms on the same computer. Rust was not the reason: it had the new layout in under half a millisecond. The time went into building views:

- What is in front was a field of every sidebar row. One click made every row a new object, so the whole sidebar was built again, twice for each click.
- Panes of a tab were taken down when it was left, and built again when it came back.
- Shared controls passed their optional props on with a computed JSX spread. NSH evaluates such a spread again at every read of any prop, and an element prop is built by reading it, so one icon button built 52 tooltips and threw them away.
- A click acted when the button came up, so everybody also waited for their own finger.

## Decision

**A click changes what is in front. It does not build anything that was there before.**

1. **What is in front is not part of the lists.** The sidebar keeps its rows and the key of the row in front apart. A click changes only the key, and only the row that was in front and the one that is now draw anew.
2. **A new snapshot keeps what did not change.** Every snapshot from Rust arrives as new objects. `reuse` gives the lists drawn from it the old object for each entry that is the same, so an entry that did not change costs nothing.
3. **Panes of a tab that was in front stay mounted and hidden.** `sigo-native` decides which (`LayoutShellSnapshot.kept_panes`): the tabs of the Space in front first, then the others, latest first, up to 24 panes. A tab is kept whole or not at all. A hidden pane has no render thread awake, and its Chat is not followed. It keeps the frame it last showed, so it comes back with it, and after one second gives the other two frames of its layer back.
4. **The other tabs of the Space are made ready when it is quiet**: 400 ms after the last switch, one at a time, and only in free places. A tab that somebody used is never dropped for one that nobody opened. The price: an action at the moment a tab is made ready waits for that one tab. On a busy machine 2 of 50 changes between Terminal and Chat came 22 and 155 ms late; without this none did.
5. **What only brings something to the front acts when the button goes down.** Going back is one more click, so nothing is lost by a wrong one. What folds, opens a menu, selects several, closes or explains why it cannot open waits for the release. Keyboard and assistive technology are unchanged.
6. **Gate 9 measures what a person sees**: from the mouse button going down to the new content on screen, for a tab, a Space and an agent, with 12 Spaces, 60 terminals and 20 agents. It used to measure when a request returned, which was 3 ms while people waited 200. The limit is **p95 50 ms** on a quiet computer. The first aim was two frames of a 120 Hz display (16.7 ms), but an empty AppKit window that only changes its color takes 11 ms by the same measure, and 29 ms at worst. Measured on the package with 12 Spaces, on a computer that was not quiet: median 35 to 37 ms for a tab, 33 to 34 for a Space and 29 to 32 for an agent, with p95 between 37 and 55 ms.
7. **One state says what is in front.** `activeEnvironmentId`, `activeCoreId` and `activeSpaceId` of the sidebar slice do. The `active` flag of each Space said it a second time and changed the list at every switch, so it is gone.
8. **What nobody looks at does not hold up the switch.** The application menu is brought up to date after the frame. Its items do not say what was in front when they were made: a command runs on what is in front now, and a menu of another Space is refused. The closed Command palette computes nothing.
9. **Shared controls pass props on with `split`.** `sigo/plain-spread` rejects any other spread in `apps/desktop/src/ui/`.

## What this gives up

- **Memory.** A hidden pane keeps its views and its last frame. The limit of 24 bounds it: after a walk through 8 Spaces of a 1440x900 window the app stays at 308 MB, from 177 MB at the start. It was 514 MB while hidden panes kept all three frames. Giving two back may cost a few milliseconds on the way back: median 36 ms against 33 over 64 clicks each, a difference between -1.5 and 5.5 ms at 95%. A frame has the size of the pane, so 24 full-window tabs on a 5K display could take about 1 GB.
- **A press on the wrong row cannot be taken back** by moving away before the release.

## Considered options

- **Build the sidebar rows in Rust and publish each by itself.** The first plan. Not needed: with 1 and 2 a click changes two rows, and what is left of the list costs nothing on a click. It would have moved wording and order into Rust for no time that a person can see.
- **Split `LayoutShellSnapshot` into small states.** Also planned, and left out for the same reason. It has many readers, and each of them already ignores what did not change.
- **Keep every tab mounted.** Rejected: memory would grow with the number of terminals.
- **Move the keyboard focus after the frame.** Tried on the packaged app: no steady gain for a tab, a Space or an agent, and a key pressed in between would go to the old terminal.
- **Show an image of the tab until it is built.** Rejected: for that time the terminal would show old text and take no keys.
