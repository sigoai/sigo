---
id: 0146
title: "Explainers: open over the terminal when ready, ask about what you select, and keep them in the sidebar"
group: Explainers (decided 2026-12-15)
date: 2026-12-15
---

# 0146 Explainers: open over the terminal when ready, ask about what you select, and keep them in the sidebar

> 2026-12-15, decided by the agent on delegation from the owner. Builds on [ADR-0075](../../adr/0075-explainers.md). Revises [0069](./0069-workspaces-entry-in-sidebar-footer.md), [0076](./0076-workspace-top-bar-tasks-documents-designs.md), and [0123](./0123-projects.md), and extends the peek of [0081](./0081-files-rail-peek-and-file-pane.md).

## Background

A skill such as `/show-me` opens its HTML in the system browser. The person leaves Sigo to read it, comes back to ask about it, and cannot find it weeks later. Workspaces sit behind a Labs button in the sidebar footer, while an Explainer belongs to a person first, so a Workspace tab alone is the wrong home.

## Decision

### When one is ready

- It opens in the peek, which never resizes a terminal. This happens only on the device that controls the terminal, while that terminal is focused, no other peek or dialog is open, and nothing has been typed for 5 seconds.
- The peek takes keyboard focus as in 0081, so `Esc` closes it and never reaches the agent.
- Otherwise nothing opens. `Explainers` in the sidebar shows an unread dot, and the terminal keeps a link that opens it.
- A new version of an Explainer that is already open replaces the content in place, keeps the reading position, and shows `Updated to v4` with `Undo view`.
- "Open as pane" pins it beside the terminal, like a file.

### Finding it later

- The sidebar body gains `Explainers` after `Inbox`. Its list shows a thumbnail, title, repository, and time, newest use first, with `Older` collapsed at the end. `Shared with me` is a second view. There are no folders or tags.
- The Workspace top bar gains an `Explainers` tab after `Designs`, with only those shared there. It has no "new" button.
- The Command palette finds Explainers by title and text and opens them at the match.
- The empty list says `Ask an agent to explain something. It will appear here.`

### Reading

- The content fills the surface. Sigo's bar above it holds the title, version, who can see it, the source file notice, and `Share`. The content never draws over this bar.
- Who can see it is always visible: `Only you`, the Workspace name, or `Public: v3`. When the public link is behind, the bar adds `Update to v5`.
- Version history lists each version with its time and the follow-up that caused it.

### Asking

- Selecting text or clicking a part of a diagram shows `Ask` and, on a shared Explainer, `Comment`. The question box names who will answer: `Original conversation`, `New agent on <Computer>`, or `Waiting for <Computer>`.
- Follow-ups sit in a side column beside the part they refer to and collapse to markers on narrow surfaces. A follow-up that cannot find its part any more keeps its quoted text.
- Follow-ups and comments look different and are never mixed in one thread, because one is private and the other is not. `Post to comment` copies an answer across.
- A finished answer appears in the Inbox under `Done`. A question from the agent appears under `Needs you`.

### Sharing

- `Share` opens one panel with two independent parts: `Workspace` and `Public link`.
- The first time, turning on the public link opens the review: the public preview, what the automatic check found, the optional owner name, and `Anyone with the link can read and forward this`. The one primary button is `Make v3 public`.
- Moving to a newer version opens the same review with the differences marked.

### Public page

- It shows the content and one slim bar with `Made with Sigo`, the version's date, `Content is not verified by Sigo`, and `Report`. There is no sign-up prompt over the content.

### Phone

- The first release covers reading, follow-ups, comments, and approving a public version. Explainers are reached from search, Inbox rows, and links. Root tabs stay as in [0118](./0118-mobile-root-tabs-push-navigation-stack.md).
- An Explainer is a pushed detail screen at phone width. Follow-ups open as a bottom sheet.

## Rationale

Opening over the terminal keeps the reader next to the agent that can answer, and the peek already guarantees that nothing moves. The conditions on opening matter more than speed: an overlay that appears while someone types loses their input. Showing the audience at all times prevents the one mistake that cannot be undone.

## Superseded old decisions

- 0069: the sidebar body also holds `Explainers`.
- 0076 and 0123: the Workspace top bar has five tabs: `Tasks`, `Projects`, `Documents`, `Designs`, `Explainers`.

## Corresponding check rules

Desktop and Web reference boards. Each state renders in light and dark themes.

| Board                                                 | States to check                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [DeskExplainerList](../DeskExplainerList.dc.html)     | `recent` shows Explainers after Inbox with the list ordered by most recent use and Older collapsed. `older` expands it in place. `shared` switches to Shared with me. `empty` shows the first-use copy. `workspace` selects Explainers after Designs and offers no create action.                                                                                            |
| [DeskExplainerReader](../DeskExplainerReader.dc.html) | `private`, `workspace`, `public`, and `public-behind` show the audience and public version independently. Compare `source-match` and `no-sources` with the changed-file notice in `private`. The Workspace reader sees the count without file names.                                                                                                                         |
| [DeskExplainerReader](../DeskExplainerReader.dc.html) | `deferred` keeps the terminal focused, shows the unread dot, and leaves a link in the terminal. `peek` overlays the same terminal geometry and takes keyboard focus. `pane` shows the intentional split. `updated` keeps the reading position when a new version arrives and offers Undo view. `undo` shows the earlier version again.                                       |
| [DeskExplainerReader](../DeskExplainerReader.dc.html) | `history` lists the source follow-up and time for each version. `earlier-version` offers to restore as a new version. `delete-menu`, `delete-confirm`, `deleted`, and `restored` show the 30-day restore window and that restoring leaves public access off. `loading`, `offline-cached`, `offline-uncached`, and `error` distinguish progress, offline access, and failure. |
| [DeskExplainerEntry](../DeskExplainerEntry.dc.html)   | `first-publish` prompts on the first publish from a computer and explains service storage. Declining keeps the file on the computer. `search` shows both a title match and a text match. `search-match` on DeskExplainerReader shows the destination highlight.                                                                                                              |

### Follow-ups, comments, and Workspace sharing

- The reader shows selection actions for text and diagrams. A private view offers `Ask`, a Workspace Guest sees `Comment`, and the owner of a shared Explainer can choose either. The composer names the destination before sending. Untrusted browsers can read. Sending requires a trusted device. [DeskExplainerDiscussion](../DeskExplainerDiscussion.dc.html)
- Compare the queued, waiting, delivered, answered, needs-you, withdrawn, failed, and unanchored follow-ups. Waiting offers withdrawal or another eligible computer. When an anchor is unavailable, the thread retains the original quote and version and the selection highlight is absent.
- Compare the private follow-up card with the Workspace comment card. Workspace comments show people and replies, with `From v3`, `Addressed in v5`, and `Resolved` tracked independently. `Ask agent` opens an editable private follow-up with the comment attributed and quoted. `Post to comment` is an explicit action on the private answer and copies the answer into the Workspace thread. A Workspace copy keeps the comment thread and its replies.
- The `Share` panel has independent Workspace and public link sections. The owner can share with one eligible Workspace or stop sharing while a public link is active. Workspace members can reach shared Explainers under the fifth tab. An old Workspace link shows `No longer shared` after an unshare. After the owner leaves, the latest version remains available with `Former member` attribution, comments, and a Workspace link. The Workspace Owner can remove the copy. [DeskExplainerWorkspace](../DeskExplainerWorkspace.dc.html)
- Compare the `@` picker, the optional sharing prompt, and the linked chips in a Document and a Task. A member who cannot read the Explainer sees `Private Explainer` without the title or a link. Inserting the chip leaves access unchanged until the owner chooses `Share with Payments`.
- Both boards use wide and narrow desktop widths in dark and light themes. At narrow widths, a selection shows separate follow-up and comment markers. Activating one opens its thread over the reader, with the selected content still visible.

Run `pnpm design:check` to verify board and manifest coverage. Render each board with `pnpm design:render <Board>` and verify the states above in both themes. When implementing auto-open, verify each gate independently: current device controls the focused terminal, no peek or dialog is open, and typing has been idle for at least five seconds. Verify Escape returns focus without sending a key to the terminal and that opening or closing a Peek preserves its PTY size. See [0081](./0081-files-rail-peek-and-file-pane.md).

Share review, the public page, and phone screens have separate board coverage.

### Public links and phone check rules

| Board                                                                                                                 | States to check                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [DeskExplainerPublicReview](../DeskExplainerPublicReview.dc.html)                                                     | `clean` shows the exact public content with collapsed sections expanded, the automatic check result, the name off by default, and a single approval action. `secret` blocks approval and masks the finding. `suspicious` shows location and type and leaves the decision with the owner. `named` previews the attribution. `update-diff` marks additions and removals against the current public version.         |
| [DeskExplainerPublicLink](../DeskExplainerPublicLink.dc.html)                                                         | `never-enabled`, `on`, `behind`, `turn-off`, and `off` keep Workspace sharing and the public link independent. `reset` warns that the old address will stop working. `reset-done` shows the new address with the same approved version. `taken-down` tells the owner about the removal. `inbox-request` and `inbox-update` name the exact version and open review from Needs you.                                 |
| [WebExplainerPublic](../WebExplainerPublic.dc.html) and [WebExplainerPublicPhone](../WebExplainerPublicPhone.dc.html) | `published` shows the version date and the Sigo footer. `named` shows optional owner attribution. `report` and `reported` show the reporting flow without sign-in. `off` and `removed` show distinct messages without revealing the page title or content.                                                                                                                                                        |
| [IOSExplainers](../IOSExplainers.dc.html) and [AndroidExplainers](../AndroidExplainers.dc.html)                       | Check the personal, expanded Older, Shared with me, and empty lists. Open the pushed reader and compare private, Workspace, and public visibility with `reader-public-behind`. Compare selection actions, collapsed markers, the private follow-up sheet, and the Workspace comment sheet. From `inbox-request`, compare `approve`, `approve-secret`, `approve-suspicious`, `approve-name`, and `approve-update`. |

Use the same routes and review rules on both phones. On iOS the pushed detail has a centered title, system back chevron, and glass bar controls. Dismiss a follow-up or comment sheet with Close or a downward swipe. Edge swipe pops the reader back to its entry point. On Android the Material 3 small top app bar uses a leading back arrow and a start-aligned title. Follow-up and comment modal bottom sheets use the Material drag handle. Android system Back dismisses the current sheet before popping the reader. The app keeps the existing Inbox, Bots, and Spaces root tabs. Search, Inbox rows, and links lead to Explainers without adding a root tab.

Keep the preview and the review controls separately scrollable on narrow screens as needed so that the approval action and public audience warning remain visible. The footer belongs to Sigo and stays outside the public content frame. A takedown tells the owner in the app and shows only the generic removal message at the public address.
