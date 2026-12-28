---
id: 0179
title: "Tabs on top, places and agents in the sidebar, no Home on the desktop, and the dots of the mark for what works"
group: Main window (decided 2026-12-22)
date: 2026-12-23
---

# 0179 Tabs on top, places and agents in the sidebar, no Home on the desktop, and the dots of the mark for what works

> Partly superseded by [0227](./0227-a-navigation-with-three-places.md) (2026-12-28): Bots, Terminals and Workspaces are three places in a navigation at the left edge. Tabs, marks and `Agents` by state stay.

> Amended by [0212](./0212-the-sidebar-lists-one-computer.md) (2026-12-26): the sidebar starts with one computer, and `Agents` lists those of the computers that are listed.

> 2026-12-23, decided by the owner step by step on the boards. The first look at the built window of [0168](./0168-main-window-one-tree-one-sheet.md) and [0169](./0169-one-main-line-and-home.md) brought the feedback that the sidebar had moved too far from herdr-app, and that switching inside a Space had no place. No code follows this decision yet.

## Background

- **The tabs were gone.** The panes of a Space that were not in view had no row, no name and no key.
- **One tree mixed two questions**: where things are, and what needs me. An agent that waited could be three levels down on a folded computer.
- **Home was a second list of what the sidebar already says**, and a page to pass before the work.
- The marks said nothing about Sigo: the square of a Space was herdr-app's, and a gray spinner is everybody's.

## Decision

### The window

- **A tab strip above the cards**, level with the window controls, always there while a Space is open. A tab is one page of panes: the agent's icon, its name, its state. It is 26px high with 12px text, one step below the 13px title of the card, and as wide behind as in front (the owner saw 30px in the real window and asked for less, 2026-12-23). Tabs shrink to 132px, then the ones out of view are behind a number. `+` lists a terminal, the agents found on that computer with a number each, then the rest.
- **The front tab lights the dots around it**: the halftone of the mark, still, following the rounded edge, never under a name, an icon or a state. The light moves to another tab in 240ms, at once with reduced motion.
- **The sidebar follows herdr-app: places above, agents below.** Places are `Bots`, then `Spaces` by computer. `Agents` lists every agent once, as Space and title, how long it has been so, and its state; sorted by what needs you, or by Space. No line between the two; each scrolls by itself.
- **A computer and a Space are told apart by color and mark, not by indent.** A computer is small gray text with a thin icon and always has its `+`; the only one has no row while it is empty ([0186](./0186-an-empty-sidebar-has-one-way-on.md)). A Space has a mark in its own color. Only a worktree is indented, under its Space.

### No Home

Home is gone from the desktop, with its row, its page and its message field.

| It was on Home                                        | Now                                                                                                                                            |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| What needs you                                        | `Needs you`, the first group of `Agents`. A click opens the tab, with the focus on the question                                                |
| Invitations, access requests, a Workspace handed over | A red dot on the Workspaces icon. That page opens with one card at its bottom center ([DeskWorkspaceWaiting](../DeskWorkspaceWaiting.dc.html)) |
| A request to read an Explainer                        | The same on the Explainers icon                                                                                                                |
| A payment that failed                                 | A red dot on the account row, which leads to Plan                                                                                              |
| The message field                                     | `+` starts an agent, and its first message is written in its own tab                                                                           |
| The first page                                        | The Space used last. Without one: `Put your agents to work`                                                                                    |
| `⌘N`                                                  | New Space again                                                                                                                                |

### Marks

- **Needs you is a red dot, done a green dot, idle a gray ring.** Only what works moves: a narrow group of amber dots, 2 by 3, its light going up and down in 1.6 s. The word is `Working`; `In progress` stays the name of a Task or Project status.
- **A Space is the 3 by 3 halftone of the mark**, growing towards a corner of its own. While an agent works in it the light goes left and right.
- **What is folded shows a tail of dots** when something inside works or waits: red when something needs you, else amber. It flows while an agent works and stands still, at full strength, when it only waits. There is no dot after it.
- **An empty page has a picture made of the same dots** ([EmptyArt](../EmptyArt.dc.html)), a title that invites, one line and the button that fills it. Its colors and sizes are in [0185](./0185-empty-pages-have-the-colors-of-the-mark.md).

## Rationale

People come from herdr-app and know its two lists: the upper one is where, the lower one is who. A red dot is understood without learning; motion is worth having only where something moves in fact, so the brand's dots stand for work and nothing else.

## Rejected alternatives

- **Every state as a group of dots.** Too hard to read: four small patterns had to be learned.
- **An exclamation mark for `Needs you`.** A red dot says it with less.
- **A red dot at the end of the tail.** The tail is already red.
- **Spaces indented under their computer**, and a line between places and agents.
- **Home kept as a page behind an icon.** It would be a third place that says what needs you.

## Not covered

- **Several agents on one task** ([DeskTries](../DeskTries.dc.html)) was started from the message field of Home. Its page stays, as a tab of the Space, but nothing on the desktop starts it now.
- **Phone and tablet keep their Home tab** ([0177](./0177-the-phone-follows-the-same-line.md)); there it is the list itself. The red dot, the moving amber dots and the word `Working` are the same there; done and idle keep their time instead of a mark.
- Code.

## Superseded old decisions

- [0168](./0168-main-window-one-tree-one-sheet.md): no tabs, and the sidebar as one tree. The raised cards on one ground stay.
- [0169](./0169-one-main-line-and-home.md): Home on the desktop, and `⌘N` for its message field. The main line stays.
- [0173](./0173-answers-that-cannot-go-wrong.md), [0174](./0174-options-are-equal-and-answered-where-they-are-read.md): what they say about Home holds for the phone only.
- [0008](./0008-agent-status-colors.md): blue and the gray spinner for an agent at work, and no mark for done and idle.

## Corresponding check rules

- Rules [M2 to M4, M9, M14, M16 to M18](../rules/main-window.md), [A11, A12, A16](../rules/answering.md) and the [state marks](../rules/words-and-marks.md), checked by eye.
