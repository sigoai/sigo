---
id: 0077
title: "Workspace Documents screen: Document tree, block editor, margin comments, revisions, and Bot Suggestions"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0077 Workspace Documents screen: Document tree, block editor, margin comments, revisions, and Bot Suggestions

> 2026-12-06, owner-approved defaults for the `Documents` tab of a Workspace. Builds on [ADR-0034](../../adr/0034-board-docs-and-designs.md) and fills in the `Documents` card that [0076](./0076-workspace-top-bar-tasks-documents-designs.md) left as a placeholder. Drawn in the `DeskWorkspaceDocuments` board.
>
> 2026-12-14, revised in place to match [ADR-0069](../../adr/0069-documents-architecture.md): editing is live with carets and presence, the conflict dialog is withdrawn, sync status is always visible, the block set grows, mention chips and Backlinks are added, the tree gets a row context menu and Trash, comments survive deleted text, and Suggestions are applied per change. Each section names the ADR-0069 delivery stage that builds it: **M1** foundation, **M2** revisions and comments, **M3** Bot reading, Read receipts, and Suggestions.
>
> 2026-12-14, second revision: a sync failure no longer pauses editing (local-first); only a device that cannot save locally pauses it, in the new `save-error` state. Presence colors move to the `line-presence-*` tokens, and the Workspace bar gains an online `pending` label.

> 2026-12-29, third revision: `Document revisions and history` is now [Earlier versions](#earlier-versions-m2), one list for the text of a Document, the description of a Task and the brief of a Project. People see versions with a name or what changed, never a number. The numbers that are left in this decision (`#9`, `#11`) belong to M3 and are rewritten with that stage.

> 2026-12-29, fourth revision: [Comments](#comments-m2) and the [Document header](#document-header) say how a comment starts, how a thread is resolved, what the margin holds and what happens to it beside `Earlier versions`. There is no separate panel of all comments.

## Background

0076 gave a Workspace a top bar with `Tasks`, `Documents`, and `Designs` tabs and deferred the content of the `Documents` card. ADR-0069 fixed the architecture: live Tiptap and Yjs bodies with a stable id per block, the title as part of the shared body, a tree with unlimited depth and a 30-day Trash, comments and Suggestions kept outside the body, and JSON revisions. This decision turns that model into one screen.

## Decision

### Layout (M1)

- The `Documents` tab fills the Workspace card of [0070](./0070-workspace-main-area-card.md) with two columns: a **Document tree** on the left and the **editor** on the right, separated by a hairline.
- **Editor**: a centered column with a readable measure, the optional icon, a large title, then blocks. The card header holds the Document controls; the Task-only controls of 0076 do not appear on this tab.
- **Empty Workspace** (no Documents yet): the tree shows only `New Document` and `Trash`, and the editor area shows one sentence about what Documents are and who can see them (everyone in the Workspace edits them together; the Bots added to the Workspace read them), and a `New Document` button.

### Document tree (M1)

- About 240px, always visible (it does not collapse). Rows are nested Documents at **any depth**, indented 16px per level, with an expand arrow when a Document has children, its icon (or the document glyph when it has none), the title, and a `+` that appears on row hover, and stays on the open row, and adds a child Document. The open Document uses the flat selected fill of [0059](./0059-flat-selection-no-shadow.md). The top-bar primary button `New Document` ([0076](./0076-workspace-top-bar-tasks-documents-designs.md)) creates a top-level Document.
- **Drag to reorder**: dragging a row shows a line between siblings to reorder, or highlights a row to nest inside it. A move carries the whole subtree. A move that would put a Document inside its own subtree is refused.
- **Row context menu** (right click, or the `...` button that replaces the `+` on the row being acted on): `Rename`, `Add Document inside`, `Move to…`, `Copy link`, `Available offline` (a switch), and, after a separator, `Delete` in the danger color.
- `Delete` moves the Document and everything nested under it to **Trash** for 30 days, with no confirmation dialog; an undo toast names the Document and the number of nested Documents.
- The bottom of the tree holds `New Document` and `Trash`.

### Trash (M1)

- `Trash` opens a list in the editor area: each Deleted Document with its title, how many Documents went with it, who deleted it and when, and the days left. `Restore` appears only for the person who deleted it and the Workspace Owner; other members see `<name> or the Owner can restore` instead.
- Restoring brings back exactly what that deletion removed, under its former parent. When the former parent is gone, the Document returns at the top level and a toast says so: `Release checklist is back at the top level. Its former parent, Q4 launch, was deleted.`
- Nothing skips Trash. After 30 days the Document is purged.

### Editor (M1)

- **Title**: the first line of the shared body. Concurrent typing in the title merges like any other text; the tree, breadcrumb, search, and links show the title derived from it.
- **Icon**: optional, shown as a tile above the title and in the tree. There are no covers.
- **Blocks**: paragraph, headings 1-3, bulleted, numbered, and to-do lists, toggle, quote, callout, code with syntax highlighting (the `syntax-*` tokens), divider, image, and table. Table cells hold inline content only; cells never merge.
- **Mention chips**: inline links to a member (`@Mei`, in the accent color), a Task (status glyph, key and title, status), a Document (icon and title), or a Project (glyph and name). Titles and statuses stay live. A chip is a link, never an embedded editable object ([ADR-0034](../../adr/0034-board-docs-and-designs.md)).
- A **block handle** (a six-dot grip with a `+`) appears in the left gutter when the pointer is over a block. It drags to reorder and opens the block menu (turn into, duplicate, delete, comment).
- Typing `/` at the start of an empty block opens the **command menu**: the full block set grouped into `Text`, `Lists`, and `Blocks`, each row showing its Markdown shortcut where one exists (`#`, `##`, `###`, `-`, `1.`, `[]`, `>`, ` ``` `, `---`). It filters as the person types; `Esc` closes it.
- Typing `@` opens the **mention picker**: recent `People`, `Tasks`, `Documents`, and `Projects`, each with a secondary detail (role, status, or parent), filtering as the person types.
- Saving is automatic; the editor never shows a Save button.

### Live collaboration and sync status (M1)

- Editing is live for everyone. Other people's **carets and selections** show in their presence color with a name tag, and the Document header shows a **presence stack**: the avatars of everyone else in the Document, ringed in the same color. Presence colors are the `line-presence-1` to `line-presence-4` tokens, assigned in join order and reused after four; the name tag text is `fg-on-presence`, and a remote selection is a 24% wash of the color. `DeskTaskDetail` co-editing uses the same tokens.
- There is **no conflict dialog**: concurrent edits always merge, including edits to the same block.
- **Sync status is always visible** when the Document is not fully synced, using the Workspace bar's quiet label from [0124](./0124-tasks-first-release.md): `Offline · 3 changes pending` offline (`offline`), and `3 changes pending` while online changes wait to sync (the bar's `pending` variant). Offline, editing keeps working against the local copy, presence is hidden, and the tree lists only the Documents kept on the device, with a note: `Offline. Showing the Documents kept on this computer.` (`in this browser` on the Web). Partly downloaded Documents are hidden.
- A **sync failure is never silent, and it does not stop editing** (local-first): a banner sits above the title until the changes sync (`3 changes not synced`, `Keep editing. Changes are saved on this computer and sync when you retry.`, `in this browser` on the Web) with `Retry`, and the bar shows `3 changes pending`. The banner cannot be dismissed; the count follows the unsynced changes, and editing keeps saving locally. Presence is hidden until the Document reconnects.
- **Editing pauses only when the device cannot save either**, for example when browser storage is full: the banner reads `Changes cannot be saved`, `Editing is paused. Storage in this browser is full.` (`This computer is out of disk space.` on Desktop) with `Retry`, and the body dims and stays read-only until saving works again.
- `Available offline` in the row menu keeps a Document and the Documents nested under it on this device; recently opened Documents are kept too.

### Backlinks (M1)

- Below the last block, a **Backlinks** section lists the Documents, Tasks, and Projects that mention this Document: glyph or status, title, a one-line context excerpt, and the kind (`Task`, `Project`, `Document`). It is derived from mention chips and has no manual entries.

### Document header

- **Breadcrumb** (M1): parent Documents, then the open Document. The top-bar Workspace switcher already names the Workspace, so the breadcrumb starts below it.
- **Presence stack** (M1), described above.
- **Mei wrote, 5m** (M1): the last editor and a relative time. From M2 it opens a small popover with who created the Document, the last change, and `Earlier versions`. In M3 the popover also lists the Read receipts.
- **Comments** entry (M2): a speech bubble with the number of open threads, and no number when there are none. It shows and hides the margin, and the grounds of the words with it. The margin is open by default while a thread is open, and this device remembers the choice. While `Earlier versions` is open the button is off; pressing it closes the versions and shows the comments.

### Comments (M2)

What a comment, its field, its menu, its draft and its reactions do is the same as on a Task ([0215](./0215-task-comments.md)). This section says only what a Document adds.

**Starting one**

- Selecting text shows `Comment` right above it, with its key. `⌘⌥M` does the same (`Ctrl+Alt+M` on Windows and Linux), and `Comment` in the menu of a block comments on the whole block, so images, tables and dividers can be discussed too. A selection may span blocks. The title takes no comments.
- The words get their ground and the card stands beside them in the same frame. The card holds only the field, with the focus in it. Nobody else sees the thread before its first comment is posted.
- `Esc` leaves the field and keeps the draft on this device. `Discard`, the small cross in the field, removes the card and the ground. A card without text goes by itself when the field loses the focus.

**The margin**

- It is the 256px at the right that `Earlier versions` uses too, and the text beside it has the same width with either. **The place has one owner at a time.** Opening `Earlier versions` hides the cards and the grounds; closing it brings them back as they were. A version shows no comments.
- At its top stand `Open | Resolved`, and `Following` or `Follow`. Nothing else: there is no panel of all comments, because the two lists are the margin itself. Without a thread it says `No open comments`, `Select some words to comment on them.`
- A card is 232px wide and level with the top of its block. Cards that would touch move down, 8px apart. The chosen one is always level with its block, and the others make room above and below it.
- The words of an open thread have a soft ground, `fill-strong`. Those of the chosen thread have a deeper one, and its card a stronger edge. The deeper one is `fg` at 24%, mixed from the token as the selection of another person is, so it needs no token of its own. Pressing the words chooses the card; pressing the card scrolls to the words. The grounds are not part of the text.
- `Reply` is always at the end of a card. New comments never move what is being read.
- Offline, `Sends when you are online` stands in the place of the time.

**Resolving**

- The check at the top right of a card resolves the thread, and so does `Resolve thread` in the menu of its first comment. The card leaves the margin and the ground goes. `Resolve with this reply` in the menu of a reply makes it the conclusion.
- `Resolved` shows the threads that are done, each beside its words with their ground, with who resolved it, when, and `Reopen`. A reply reopens it too. Threads are **never resolved automatically**.

**When the text goes**

- When the words are deleted, the thread **stays open** at its block. The card begins with `These words are gone:` and the words, struck through, in small gray text. It is a line of the card, not a notice.
- When the whole block is gone, the card stands where the text ends, the oldest first. A block without words, such as an image, says `This part is gone.` When the block comes back, so does the place of the thread.

**Guests** cannot write in the page, and comment, reply, resolve and reopen like everyone else.

**A narrow window** has no room beside the text. Each thread is one mark at the right of its block; it opens the same card over the page, 232px wide, and a press outside or `Esc` closes it. `Open | Resolved` and `Following` move into the title row.

**Being told** is in [0215](./0215-task-comments.md#being-told). In the tree, a Document with comments not read yet has a bold title, without a number or a dot.

### Earlier versions (M2)

One list, drawn once in the `EarlierVersions` board, for all three texts: 256px at the right, the same rows and the same words everywhere. The domain term stays **Document revision**; the interface only says **version**, and shows no number.

**Where it opens.** On a Document from the popover of `Mei wrote, 5m`. On a Task and on a Project from the `...` menu, after `Copy link` and what else the menu holds, before `Delete`. It takes the place of the comments or the facts beside the page, and they come back as they were when it closes. `Close` or `Esc` returns to writing.

**The list**

- `Now` is always the first row, and every version stands below it, newest first, also when the newest one is the same as `Now`. The list opens on `Now`, and the page stays editable until a version is chosen.
- A row has two lines: the name, or what changed when it has none; then who and when. A name is 600. A line that does not fit is cut off and has the whole text as its tooltip.
- Up and Down move through the versions and show each one, `Tab` reaches the button of the row, `Esc` closes. A screen reader hears the first line, everyone who edited, the time, and whether the row is chosen.
- 50 versions load at a time, the next ones while scrolling. A version made while the list is open appears by itself; the chosen version stays chosen and in its place on the screen.

**The page of a version**

- The page shows the whole version, with its title on a Document, and cannot be written in. Mention chips show their present title and status. Other people go on writing, unseen, until `Back to now`.
- What this version changed against the one before it is marked, always, without a switch. **Added** words lie on `fill-diff-added` in `fg-diff-added`. **Removed** words stand where they were, struck through, on `fill-diff-removed` in `fg-diff-removed`. In the page they are `ins` and `del`.
- A block that came or went as a whole has the ground over its full width and the word `Added` or `Removed` at its right end, so an image, a table or a divider is clear without color. The oldest version has no marks.
- The card at the bottom (rule M14) says when it was and who edited it, with `Restore this version` and `Back to now`.

**Restore**

- It asks nothing: it happens, the list returns to `Now`, and a notice offers `Undo` (rule D10). `Undo` restores what was there before, with the last words that were not yet a version. The notice shows no `Cmd+Z`, because in the text that key takes back typing.
- The restore is a new version. The versions after the restored one stay.
- On a Document the title comes back with the text. The icon, the place in the tree and the Project do not change.

**Names**

- A small button with a pencil names a version. It comes with the pointer or the focus on a row, and stays on the chosen row, so a touch screen has it too. `Now` has it as well.
- The first line turns into a field in the same room, so the list does not move. `Enter` saves, `Esc` cancels, and leaving the field saves what was typed. An empty field removes the name, or changes nothing when there was none. A name has at most 80 characters; the field takes no more.
- Naming `Now` makes the present text a version with that name, right below `Now`.
- Owners and Members name and restore. A version with a name is kept for good.

**A narrow window** (rule M15). The list lies over the page, and the page is veiled. Choosing a version with a press or `Enter` closes the list and shows the page with its card; Up and Down only move the choice. A button `Earlier versions` in the title row, there only while versions are open, shows the list again.

**When a version is made.** After five minutes without edits, when everyone has left, after 30 minutes of writing without a pause, before a restore, and when `Now` gets a name. Nothing is made when nothing changed. Every version is kept for 30 days, then the last one of each day, and always those with a name and those made by a restore.

#### Words: what changed

A **part** is one block at the top level of the text: a paragraph, a heading, a whole list, a table, a code block, an image. One to nine are words, from 10 on digits. One is `one part`, more are `parts`.

| What changed                                      | First line                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Added                                             | `Added one part`, `Added three parts`                                                           |
| Edited                                            | `Edited one part`, `Edited two parts`                                                           |
| Removed                                           | `Removed one part`, `Removed 12 parts`                                                          |
| Only moved                                        | `Moved some parts`. How many is not counted                                                     |
| Only the title                                    | `Edited the title`                                                                              |
| Two kinds                                         | `Added one part, edited two`, `Added one part, removed two`, `Edited two parts, removed one`    |
| Two kinds, one of them moved                      | `Edited two parts, moved some`                                                                  |
| The title and one more kind                       | `Edited the title, added two parts`, `Edited the title, moved some parts`                       |
| Three kinds or more                               | `Changed four parts`: added, edited and removed together. Moved parts are left out of the count |
| Three or more, one is the title                   | `Changed the title and four parts`                                                              |
| Not known, because versions before it were merged | `Edited`                                                                                        |
| What was there before versions were kept          | `Versions start here`. A text that began empty has no such row                                  |
| Made by a restore                                 | `Restored from Dec 19, 16:20`, and on the same day `Restored from 7:41`                         |

The order is always title, added, edited, removed, moved. A restore keeps its line, whatever it changed. A name takes the place of any of these.

#### Words: who and when

| Case                   | Second line                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| One, two, three people | `Mei, 2h`, `Mei and Leen, 2h`, `Mei, Leen and Ana, 2h`                                                                           |
| Four or more           | `Mei, Leen and 2 others, Dec 19`. The tooltip, the screen reader and the card name everyone                                      |
| Someone who has left   | `Noor (Former member), Dec 4`                                                                                                    |
| Nobody is known        | The time alone                                                                                                                   |
| Time                   | `now`, `5m`, `2h`, `1d`, then `Dec 4`, and `Dec 4, 2025` in another year. The tooltip has the full date and time                 |
| On the card            | `This is how it was 2 hours ago`, `This is how it was on Dec 21`. Clock times follow the 12 or 24 hours of the person's computer |

#### Words: the card and the notices

| Case                 | Words                                                                                                                             | Next step                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| A version            | `Mei and Leen edited it. Restoring keeps the versions after it.`                                                                  | `Restore this version`, `Back to now` |
| Made by a restore    | `Leen restored it. Restoring keeps the versions after it.`                                                                        | The same                              |
| Nobody is known      | `Restoring keeps the versions after it.`                                                                                          | The same                              |
| Restoring            | The button says `Restoring…` and cannot be pressed twice                                                                          | It ends by itself                     |
| Restored             | `Restored the version from 7:41`, `Restored the version from Dec 21`                                                              | `Undo`                                |
| Undone               | `The restore is undone`                                                                                                           | None is needed                        |
| The text is the same | `Nothing to restore`, `This version is the same as now.` No version is made                                                       | The list returns to `Now`             |
| Guest                | `Mei and Leen edited it. Guests can look at versions, members can restore them.` There is no `Restore this version` and no pencil | `Back to now`                         |

#### Words: when something is in the way

Nothing here changes the text. Where a button is named, it is the one that helps. The words for an old Sigo follow `Update Sigo to open Payments` of the Workspace, with the same button and progress.

| Case                                 | Where           | Words                                                                                                                              | Next step                                                     |
| ------------------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Nothing has changed yet              | List            | `What this Document was before appears here after a change.` (`the description`, `the brief`)                                      | None is needed                                                |
| Loading for 10 seconds               | List            | `This takes longer than usual`, `Your text is safe. You can go on writing.`                                                        | `Retry`                                                       |
| The list did not load                | List            | `Earlier versions did not load`, `Nothing is lost. The versions are still there.`                                                  | `Retry`                                                       |
| The next 50 did not load             | End of list     | `Older versions did not load`, `Nothing is lost.`                                                                                  | `Retry`                                                       |
| Offline when it opens                | List            | `Earlier versions need a connection`, `They appear by themselves when you are online again.`                                       | It loads by itself                                            |
| Offline with a version open          | Card            | `You are offline. You can restore it when you are online again.` `Restore this version` is off                                     | It comes back by itself; `Back to now`                        |
| Sigo is too old for the Service      | List            | `Update Sigo to see earlier versions`, `This version of Sigo can no longer open them. Your text is safe.`                          | `Update`, on the Web `Reload`; while it updates, the progress |
| One version did not load             | Page            | `This version did not load`, `Nothing is lost.`                                                                                    | `Retry`                                                       |
| Changes here are not sent            | Card            | `3 changes are only on this computer. Send them first, then restore.` (`in this browser` on the Web) `Restore this version` is off | `Try again`, as on the page itself                            |
| This device cannot save              | Card            | `This computer has no space left. Make room, then restore.` (`This browser` on the Web) `Restore this version` is off              | `Try again`                                                   |
| The result would be over 512 KB      | Notice          | `Not restored`, `The text would be over the 512 KB limit. Remove some content from it now, then restore again.`                    | `Back to now`                                                 |
| The text cannot be changed right now | Notice          | `Not restored`, `The text is as it was.`                                                                                           | `Retry`                                                       |
| The connection broke while restoring | Notice          | `Not restored`, `The connection was lost. The text is as it was.`                                                                  | `Retry`                                                       |
| The version was merged into another  | Notice          | `This version is no longer kept`, `Choose another one from the list.` The list loads again                                         | Choose another version                                        |
| The person became a Guest meanwhile  | Notice          | `Not restored`, `You are a guest in Payments now. A member can restore it.`                                                        | Ask a member                                                  |
| `Undo` did not work                  | Notice          | `Not undone`, `What was there before is still in the list.`                                                                        | `Retry`, or restore it from the list                          |
| The name was not saved               | Under the field | `Not saved.` and the key that tries again. What was typed stays                                                                    | `Enter`                                                       |
| The Document was deleted meanwhile   | Page            | The page of a deleted Document, Task or Project. A deleted one has no versions until it is restored                                | `Restore`, there                                              |

### Bot Suggestions (M3)

The numbers in this section are from before [Earlier versions](#earlier-versions-m2). They are rewritten with M3: a version is then named by its name or its time.

- A pending Suggestion shows a **banner above the Document**, inside the editor column: the Bot's halftone avatar, `Iris suggested 3 changes`, the attribution `Iris, zio-314's Bot · based on #11 · 4m ago`, the count of stale changes, and `Dismiss all` and `Apply all`.
- Each change is **highlighted inline**: added text with the diff-added fill, removed text struck through with the diff-removed fill. Every change has its own `Dismiss` and `Apply` controls at the end of its block.
- When anyone edits text a change covers, that change becomes **stale**: its highlight fades, it reads `Stale · Mei edited this`, and it can only be dismissed. `Apply all` applies only the changes that are not stale. Pending Suggestions never overlap.
- Owners and Members apply or dismiss. Applying closes a revision first, then writes one change attributed to the Bot, its owner, and the member who applied it.
- **Bots never edit directly.** There is no Bot caret and no Bot change without a member applying it.

### Read receipts and Document info (M3)

The numbers in this section are rewritten with M3 too.

- The Document info popover (opened from `Mei wrote, 5m`) shows the creator, the last change, `Earlier versions`, and the **Read receipts**: which Bots read which revision, for example `Iris read #11` and `Ada read #9`. It is small and secondary: it is not in the Document body and carries no badge.
- A receipt on an older revision than the current one reads `read #9, 2 revisions ago`, so a member can tell a Bot worked from stale content.

### Scope

- Desktop and Web only, running the same code. Mobile Documents are decided later.
- Documents and Designs stay separate systems ([ADR-0034](../../adr/0034-board-docs-and-designs.md)); the `Designs` tab is decided with its own screen.
- Out of scope: covers, embeds other than images, merged table cells, import and export, Document-level permissions, and a human suggesting mode (ADR-0069 stage 4).

## Consequences

- Board `DeskWorkspaceDocuments` has the states `empty`, `editing` (remote carets, a remote selection, presence, chips), `slash`, `mention`, `tree-menu`, `offline`, `sync-error` (editing continues), `save-error` (editing paused), `trash` (with the restore notice), `backlinks` (M1); `comments` and the `comments-*` states (`selected`, `menu`, `select`, `new`, `offline`, `resolved`, `end`, `guest`, `empty`; `comments`, `comments-selected` and `comments-new` also in a narrow window), `tree-unread`, `history` and the `history-*` states, and `info` without its readers (M2); `suggestion` and the readers in `info` (M3). The `conflict` state is removed. The top bar comes from the shared `DeskWorkspaceBar` component: its `offline` prop draws `Offline · N changes pending`, and its `pending` prop draws `N changes pending` while online (`sync-error`, `save-error`).
- `EarlierVersions` is the shared list, with a state for each case above that stands in it. `DeskTaskDetail` and `DeskProjectDetail` import it in their own `history` states, so its size and structure cannot differ. The panel of `DeskWorkspaceDesigns` has the same place, size and rows; its content is decided with Designs.
- The `Documents` placeholder in `DeskTaskList` (`tab=documents`) stays as a placeholder; the real screen lives in `DeskWorkspaceDocuments`.
- Presence colors are the `line-presence-*` and `fg-on-presence` tokens in `packages/design-tokens`.
- Open: the `Designs` tab and mobile Documents.
