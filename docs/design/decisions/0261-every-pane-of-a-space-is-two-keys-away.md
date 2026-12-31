---
id: 0261
title: Every pane of a Space is two keys away
group: Main window (decided 2026-12-31)
date: 2026-12-31
---

# 0261 Every pane of a Space is two keys away

> 2026-12-31, asked for by the owner, who chose each point below on the boards.

## Background

With ten tabs and twenty panes, a pane is hard to find. A tab shows the name of one of its panes, cut at 132px, and the list behind the number at the end of the tabs searches tabs only. The Command palette lists the panes of the front tab only.

## Decision

**The Pane overview shows every pane of the Space in front, one card each, over the whole window** (board `DeskPaneOverview`).

- **Command twice opens it, and closes it.** Only two quick presses with no other key between them count. So do the number at the end of the tabs and `Show All Panes` in the menu. Settings can turn the double press off and give the action a shortcut; it has none by default. It does not open over a dialog, Settings or the Command palette.
- **A letter goes to its card at once.** The home row is given out first. A pane keeps its letter until it closes or Sigo restarts, so the hand learns it. Past 26 panes there is none.
- **`/` or a press gives the search the focus.** Then letters are words, and the cards show none. `Esc` empties the search first, then closes. The arrows and Return work in both.
- **The pane used before this one is chosen**, so Command twice and Return goes back and forth between two.
- **Cards stand in the order of the tabs and never move by state.**
- **A card has what a person knows the pane by**: the name they gave it, else its title; its state, time and branch; and what they last asked the agent, or its question while it needs them. A terminal at a prompt goes by its folder and says which agent it stands beside. A file goes by its name.
- **The branch is the one the agent works on now.** An agent goes to a worktree while its terminal stays in the folder it began in, so the Host daemon takes the folder from the transcript and the branch from its checkout. Every agent says its own; the default branch is left out, so no branch means that one.
- **The first thing they asked is the title until the agent names its work**, also when it was a command such as `/goal`. It has no line of its own: a title that the agent gave already sums it up. An agent whose transcript cannot be told, as Codex in its daemon mode, is read from its screen.
- **What the person asked is read when the overview opens and is not stored.** It can hold a secret.
- **The window behind is blurred, here only.** With Reduce transparency, or where the blur costs frames, a darker veil takes its place.
- **A zoomed pane that hides the chosen one gives up its zoom.**
- **The pointer over a card offers to close its pane**, with the usual five seconds to undo. No key does it.

## Rationale

P1: people know a pane by what they asked it and where it is, not by a small picture of a terminal, and one look and one key is the shortest way there. The cost is that who types at once to search goes to a pane instead; `/` comes first. The order stays for the same reason: a place that is learned is found without reading.

The blur is an exception to [0240](./0240-dialogs-dim-without-blur.md). A dialog needs what is behind it as context. Here the terminals behind are the same things as the cards, and would compete with them.

## Rejected alternatives

- **`⇧⌘A`.** Two ways to learn for one thing; who has a launcher on Command twice can set a shortcut.
- **Letters search at once.** Every jump would then need a second key.
- **Two letters past 26 panes.** Some letters would wait for a second one.
- **One card for each tab.** What is pressed is a pane, and three panes in one card looked like one button.
- **Small pictures of the terminals.** They look alike, and their text cannot be read.
- **What was asked as a label of the terminal.** It would be faster, and a second copy that every client can read.

## Superseded old decisions

- [0035](./0035-summary-card.md): the manual overview on `⌘-`. It was never built, and `⌘-` makes the text smaller.
- [0178](./0178-one-dialog-and-plain-words.md): `MainOverview` went because Home and the sidebar do its job. They list agents, not panes.
- The list of tabs behind the number at the end of the tabs.

## Corresponding check rules

- `apps/desktop/src/overview/pane-overview-model.test.ts`: letters, order, search and what a card says.
- `apps/desktop/src/overview/PaneOverview.test.tsx`: the keys in both states, and what closes it.
- `apps/desktop/ext/sigo-native/src/command_hold.rs`: what counts as Command twice.
