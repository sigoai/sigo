---
id: 0146
title: "Explainers: announce them in the terminal corner, ask beside what you select, and keep them in the sidebar"
group: Explainers (decided 2026-12-15)
date: 2026-12-15
---

# 0146 Explainers: announce them in the terminal corner, ask beside what you select, and keep them in the sidebar

> Amended by [0227](./0227-a-navigation-with-three-places.md) (2026-12-28): the list of the sidebar is `My Explainers`, under Workspaces, and has no `Shared with me`.

> 2026-12-15, decided by the agent on delegation from the owner. Revised 2026-12-16 after a full review of the boards requested by the owner: the Peek no longer opens on its own, a new version no longer replaces the page being read, and the two share panels became one. Builds on [ADR-0075](../../adr/0075-explainers.md). Revises [0069](./0069-workspaces-entry-in-sidebar-footer.md), [0076](./0076-workspace-top-bar-tasks-documents-designs.md), and [0123](./0123-projects.md), and extends the Peek of [0081](./0081-files-rail-peek-and-file-pane.md).

## Background

A skill such as `/show-me` opens its HTML in the system browser. The person leaves Sigo to read it, comes back to ask about it, and cannot find it weeks later. Workspaces sit behind a Labs button in the sidebar footer, while an Explainer belongs to a person first, so a Workspace tab alone is the wrong home.

## Decision

### When one is ready

- Nothing opens on its own. A card with the page's thumbnail and title appears in the lower corner of the terminal that published it. It never takes keyboard focus, covers no prompt line, and goes away when the person opens it, dismisses it, or types in that terminal again.
- `Open` or `Cmd+Shift+X` opens the Peek. Only then does the Peek take keyboard focus, as in 0081. `Open as pane` pins it beside the terminal, like a file.
- `Explainers` in the sidebar shows an unread dot until the page is opened, and the terminal keeps a link to it.
- A request about an Explainer uses the same place: the first-publish confirmation, sharing with a Workspace, opening a public link, and deleting. It also appears in Inbox under `Needs you`, and waits there without blocking anything.

### Finding it later

- The sidebar body gains `Explainers` after `Inbox`. Its list leads with large thumbnails, because people recognize a page by how it looks. Each card has a title, repository, time, who can see it, and `Needs you` or `In progress` when a follow-up is open. `Older` is collapsed at the end and opens as compact rows.
- `Mine` and `Shared with me` are separate. An Explainer the person made appears only in `Mine`. There are no folders or tags. Search covers titles and text, and one filter narrows by repository.
- A page without a thumbnail shows its title set large on the card.
- Deleting shows `Undo`. `Recently deleted` is in the list's More menu.
- The Workspace top bar gains an `Explainers` tab after `Designs`, with only those shared there. It has no "new" button.
- The Command palette finds Explainers by title and text and opens them at the match.

### Reading

- The content fills the card edge to edge. Everything of Sigo's is on one 52px bar on the window ground above it: Back, the path, the version, changed source files, the discussion count, who can see it with `Share`, and More. Opened from a Workspace, the Workspace top bar stays and the same controls move into the card's header.
- The audience and `Share` are one button, so who can see the page is always visible: `Only you`, `Payments`, or `Payments, public v3`.
- The page keeps its own colors. Sigo passes the app's color scheme to it, and a page that supports only light stays light in the dark app. Sigo never recolors content.
- A new version never replaces the page while it is being read. A small notice says `v6 is ready` with `What changed` and `Show`. The reading position is kept after `Show`.
- The version button lists every version with the question or change that caused it. An earlier version has a strip that says which one it is, with `Back to v5`, `Compare with v5`, and `Restore as v6`. When the owner's plan hides older versions, the list says how many are kept.
- Changed source files are one quiet button. It opens the list with `View differences` and `Check against current code`. It also says plainly when nothing changed, when no files were listed, and when no online computer has the repository. The source note is in More and is marked `Only you`.

### Asking and commenting

- Selecting text or a part of a diagram shows a small toolbar next to the selection: `Ask`, `Comment` when it is shared, and `Copy`. The question box replaces it in the same place. Neither moves the content.
- The bottom row of the box always says who answers and who can read it: `Claude, original conversation` and `Only you`, or `Payments can read this`.
- All threads live in one side rail, opened from the discussion count. `Follow-ups` and `Comments` are separate tabs, because one is private and the other is not. The rail is the only thing that narrows the page, and only when the person opens it.
- A thread shows the quoted passage once, then a plain conversation. Each answer says whether the original conversation or a new agent gave it. It uses the canonical states: `In progress` with a link to the terminal, `Needs you` with reply buttons, `Waiting for <Computer>` with `Withdraw`, or an error with `Try again`. A finished answer needs no label.
- A thread whose passage is gone keeps its quote, struck through, with the version it came from.
- `Ask agent` on a comment opens an editable follow-up. `Post to Mei's comment` copies an answer back.
- A finished answer appears in the Inbox under `Done`. A question from the agent appears under `Needs you`.

### Sharing

- `Share` opens one panel with two independent rows: the Workspace and the public link. Each has a switch, its own `Copy link`, and its own confirmation inside the panel.
- Turning on the public link opens the review. It offers the latest version and shows the public page exactly as readers get it, with each finding numbered on the page and in the list beside it. `Anyone with the link can read this page and forward it` is the first line. The one primary button names the version: `Make v5 public`.
- A secret disables that button and makes `Ask agent to remove` the primary action. Anything uncertain is pointed out and leaves the decision to the person.
- Moving to a newer version opens the same review with the differences marked.

### In Documents and Tasks

- A mention uses the same neutral chip as other content. Pointing at it shows the page's thumbnail, owner, and version.

### Public page

- It shows the content and one fixed bar at the bottom with `Made with Sigo`, the version's date, `Content is not verified by Sigo`, and `Report`. There is no sign-up prompt over the content.

### Phone

- The first release covers reading, follow-ups, comments, sharing, and approving a public version. Explainers are reached from search, which also lists all of them, from Inbox rows, and from links. Root tabs stay as in [0118](./0118-mobile-root-tabs-push-navigation-stack.md).
- An Explainer is a pushed detail screen. The discussion count and the audience float at the bottom, within reach of a thumb. The version, changed source files, source note, and find are in More. Version history, comparing, restoring, and deleting stay on the desktop and web. Selection uses the system menu position, and asking, discussion, and sharing open as bottom sheets. Stopping a share or turning off the public link asks in a system alert.

## Rationale

The first version opened the Peek by itself under five conditions. Even with all of them met, it takes focus at a moment the person did not choose. A card carries the same news and costs nothing to ignore. The same reasoning applies to new versions: text that changes while someone reads it breaks their place and their trust in what they just read.

Showing the audience at all times prevents the one mistake that cannot be undone.

## Superseded old decisions

- 0069: the sidebar body also holds `Explainers`.
- 0076 and 0123: the Workspace top bar has five tabs: `Tasks`, `Projects`, `Documents`, `Designs`, `Explainers`.

## Corresponding check rules

Each state renders in light and dark themes. [ExplainerPage](../ExplainerPage.dc.html) holds the sample pages every other board imports. It stands for content an agent wrote and is never implemented.

| Board                                                                                                                 | States to check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [DeskExplainerList](../DeskExplainerList.dc.html)                                                                     | `mine` mixes unread, needs-you, in-progress, shared, public, light-only, and missing-thumbnail cards. `older` opens the compact rows. `card-menu`, `after-delete`, and `recently-deleted` cover deletion. `shared` and `workspace` show owners. `search` highlights title and text matches. `empty` offers a prompt to copy.                                                                                                                                                                                                                                      |
| [DeskExplainerReader](../DeskExplainerReader.dc.html)                                                                 | `private`, `shared`, and `member` show the audience and the two places the controls live. `light-page` keeps light paper in the dark app. `ready` keeps the terminal focused. `peek` and `pane` follow 0081. `new-version`, `differences`, `history`, `history-limited`, and `earlier-version` cover versions. `sources`, `sources-unchanged`, `sources-unavailable`, `no-sources`, `checked`, and `source-note` cover whether it still holds. `find`, `menu`, `delete-confirm`, `deleted`, `loading`, `offline`, `offline-uncached`, and `error` cover the rest. |
| [DeskExplainerDiscussion](../DeskExplainerDiscussion.dc.html)                                                         | `select-*` and `ask*` never move the page compared with the reader at the same scroll position. A Guest has no `Ask`. `follow-ups`, `answered`, `waiting`, `failed`, `answer-for-comment`, and `original-removed` show every follow-up state. `comments` and `comment-thread` show the Workspace side. `empty` explains how to start.                                                                                                                                                                                                                             |
| [DeskExplainerShare](../DeskExplainerShare.dc.html)                                                                   | The button in the bar always matches the rows in the panel. `stop-sharing`, `turn-off`, and `reset` confirm in place and name the effect on others. `taken-down` tells the owner.                                                                                                                                                                                                                                                                                                                                                                                 |
| [DeskExplainerPublicReview](../DeskExplainerPublicReview.dc.html)                                                     | `secret` blocks approval and masks the value. `suspicious` leaves the decision open. Each finding is visible on the page. `named` changes the public bar. `update` marks additions and removals.                                                                                                                                                                                                                                                                                                                                                                  |
| [DeskExplainerEntry](../DeskExplainerEntry.dc.html)                                                                   | `first-publish`, `share-request`, `public-request`, and `delete-request` never take focus and also appear in Inbox. `search` shows a title match and a text match.                                                                                                                                                                                                                                                                                                                                                                                                |
| [DeskExplainerWorkspace](../DeskExplainerWorkspace.dc.html)                                                           | The `mention-*` states cover picking, the sharing offer, the hover preview, the private chip, and a Task. `workspace-copy`, `copy-menu`, and `no-longer-shared` cover what stays after the owner leaves or stops sharing.                                                                                                                                                                                                                                                                                                                                         |
| [WebExplainerPublic](../WebExplainerPublic.dc.html) and [WebExplainerPublicPhone](../WebExplainerPublicPhone.dc.html) | The bar stays at the bottom in every state. `off` and `removed` reveal neither title nor content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [IOSExplainers](../IOSExplainers.dc.html) and [AndroidExplainers](../AndroidExplainers.dc.html)                       | The same routes and rules on both. iOS uses glass bar buttons and edge swipe. Android uses the Material 3 small top app bar, and system Back closes the sheet before the reader. The review keeps the audience line and the button visible while the page scrolls.                                                                                                                                                                                                                                                                                                |

Run `pnpm design:check` to verify board and manifest coverage. Render each board with `pnpm design:render <Board>` and verify the states above in both themes. When implementing, verify that the ready card leaves keyboard focus and the PTY size unchanged, that Escape returns focus from the Peek without sending a key to the terminal, and that opening the toolbar or the question box does not change the content frame's size or scroll position.

## Implementation status

Reconciled with shipped behavior in SIGO-923 (deliberate exceptions are registered in `docs/design/manifest.json`):

- **Pages of a Workspace:** `Tasks`, `Projects`, `Documents`, and `Explainers`, in the list beside the page (`Explainers` follows `Documents` until `Designs` is built). `Mine` is `My Explainers`, and what others share is under its Workspace ([0227](./0227-a-navigation-with-three-places.md)).
- **Web and Desktop list and reader:** search covers titles and full body text in both the Explainers list and Command palette; repository filter/metadata chips on list cards and Find in page in the Web/Desktop reader remain registered exceptions for follow-up.
- **Mobile:** covers list, search, reader (with Find in page), follow-ups, comments, sharing, public review/approval, and cached offline reading (offline hides discussion and sharing until the Service verifies live state; source file diffing stays on Web and Desktop; Mobile Inbox surfaces public takedown notices while agent follow-up/request Inbox rows ship on Web and Desktop first).
