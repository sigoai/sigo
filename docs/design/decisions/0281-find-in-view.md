---
id: 0281
title: "Find in view: ⌘F narrows the Task list in front, and one rule matches a Task everywhere"
group: Workspaces (decided 2027-01-02)
date: 2027-01-02
---

# 0281 Find in view: ⌘F narrows the Task list in front, and one rule matches a Task everywhere

> 2027-01-02. The owner asked for a complete Task search after comparing with `Find in view` of Linear, accepted the scope, and delegated the remaining decisions to the agent. [DeskTaskList](../DeskTaskList.dc.html) draws it in the states `find-*` (List) and `find-board-*` (Kanban), and [DeskPalette](../DeskPalette.dc.html) a Task found by a label in `labels-mixed`. Built on 2027-01-02 for the list, `⌘K`, the Service and the CLI. The matching rule amends [ADR-0065](../../adr/0065-command-registry-and-command-palette.md).

## Background

- **Nothing finds a Task in the list on screen.** With 89 open Tasks on a Kanban, a person scans the cards or leaves the Kanban for `⌘K`. The query engine can already search, but the list never passes it any text.
- **`⌘K` misses what a person sees.** As soon as a query holds a Chinese character, it must be one unbroken part of the title. `telegram 图片` does not find a title that holds both words.
- **Three matchers disagree.** The palette matches scattered letters and no descriptions, the list engine and the CLI match whole words and descriptions. The CLI has its own copy in Rust.

## Decision

### Two ways in

- **`Find in view` answers "which of these", `Search` answers "where is it".** `⌘F` narrows the list in front; `⌘K` looks across every Workspace. There is no page of search results.
- **Every View has it,** as List and as Kanban, on Web and Desktop. `Updates` does not: it lists changes, not a set of Tasks. The page of a Project does not either: it shows Outcomes and has no Task list. A Task list that a Project gets later has it too.
- **On the Desktop the page says whether it has a list to look in.** The menu item and the Command are off everywhere else, and the key does nothing there.

### What matches

- **One rule for a Task everywhere:** the list, `⌘K` on the device, the search of the Service, and the CLI.
- **Every word of the query must appear, in any order.** Words are separated by spaces. Case and full-width forms do not matter, and a word matches inside a longer one, so Chinese needs no word boundaries.
- **The words are looked for in the number, the title and the names of the labels, taken together.** `1475 bug` finds the Task with that number and that label.
- **Scattered letters do not match a Task.** A title is long enough to hold almost any few letters. Short names, such as those of Spaces, keep fuzzy matching.
- **A description is a second circle.** A Task is found in its description when the words are there or in the first circle together, and it is counted apart. `⌘K` leaves descriptions out.

### The field

- **A magnifier stands left of `Filter`.** It, or `⌘F` (`Ctrl+F` on Windows and Linux), opens the field in its place. `⌘F` again selects the text. In a terminal the same key still finds in the terminal.
- **The list follows each letter,** with no delay and no spinner. While an input method composes, the list waits for the word.
- **The first result is active as soon as there is text,** or the Task whose number is exactly the query. `↑` and `↓` move, `↵` opens, and the field keeps the focus.
- **`Esc` clears and closes at once,** and the focus goes to the list, or to the card of a Kanban. The Task that was active stays in sight and is the one that the next keys act on. Its group in a List stays open, and the others fold again. Keys that an input method uses stay with it.

### The results

- **Nothing is sorted again.** Groups, columns and order stay as the View has them. What matched is marked in the number, the title or the label.
- **Counts say how many of how many:** `6 / 89` in the toolbar, `3 / 38` on a group.
- **A folded group of the List opens while it holds a result,** and so does a folded parent Task. They fold again afterwards, except for the group of the active Task after `Esc`. An empty group is left out.
- **The columns of a Kanban stay where they are,** also without a result. A folded column stays folded and shows its count.
- **A Sub-task found without its parent** stands alone and names the parent, as with a filter.
- **When the active Task leaves the List, no row is active** until an arrow key or a click, also after the find. A key must never act on a Task that nobody chose.
- **A selected Task that is no longer shown is no longer selected,** as with a filter.

### The line below the toolbar

- **One line, for List and Kanban, says what else there is,** and is there only when it has something to say.
- **`12 more in descriptions`** adds them in their own groups and columns, each with the part of the text that matched. When nothing else matches, they are shown at once.
- **`3 more in All tasks`** counts what the View leaves out, and opens `All tasks` with the same text. The filters of the View are not touched, so there is nothing to save.
- **Nothing at all** says `No Tasks match "..."`, and `Search all Workspaces` opens `⌘K` with the text. On the Desktop that is the palette of the window, over every computer.

### What the boards settle

- **Finished Tasks are found too, so the counts hold them:** `6 / 31` where the toolbar says `15 open` before.
- **What matched is never cut off.** A label that matched is shown where there is no room for labels, and takes the place of who works on the Task. The part of a description has a line of its own under the title, and begins at a whole word where the text has spaces.
- **The mark is a neutral fill behind the letters,** not a weight or a color: the title of an unread Task is bold already, and letters that change their weight would move at each key.
- **A first result outside of the Kanban is scrolled into view.** The columns keep their order.
- **In a narrow window the field takes the room of Views,** which go behind `More`. The open View keeps its tab. Below 40rem the field has a line of its own. Below 28rem `Filter` and `Display` show only their icons.
- **A Kanban by label can gain a column:** that of a finished Task that was found and has a label no open Task has.
- **A Task with exactly that number in a folded column opens with `↵`,** although no card is active.

### Where the text is kept

- **In the address, as `?find=`,** because it says how the page is shown ([ADR-0136](../../adr/0136-the-path-names-the-page.md)). A reload, a link, and the way back from a Task keep it. Typing replaces the entry in the history and adds none. While there is a text, the address names the View too, so a link finds the same Tasks for everyone.
- **The way back from a Task keeps the active result,** so `↓` goes on from it.
- **It is not part of the View.** It never offers `Save`, and opening another View drops it. `3 more in All tasks` is the only way that takes it along.

### `⌘K` and the CLI

- **`⌘K` finds a Task by the name of a label,** below those found by number or title, and the row shows that label. The Service does the same, so an answer does not change when it arrives.
- **`sigo task list --search` follows the same rule.** It leaves descriptions out and ends with how many more are there; `--descriptions` adds them. With `--json` the number is a field.

## Rationale

P1 decides: the Task is found without leaving the list or the keyboard, and what is not shown is counted instead of kept silent. P2 gives the rule one definition with one set of cases that TypeScript and Rust both run. P3 leaves out a page of results and a second query language.

The budget of [0124](./0124-tasks-first-release.md) holds: 50 ms for 10,000 Tasks, measured with long descriptions. Reading the descriptions for the first time costs more than the search itself: about 20 ms on a Mac with Apple silicon. The page does that between other work, in slices of 8 ms, as soon as the field opens, so it is not part of the budget. Only a link with `?find=` waits for both at once.

## Rejected alternatives

- **Descriptions in the first circle.** They are long. Most results would hold the word where nobody sees it.
- **Sorted by relevance.** The list would move under the eyes at each letter. `⌘K` ranks.
- **The text as a filter of the View.** Each look for a Task would leave an unsaved change.
- **A button that clears the filters.** It changes the View to answer a question.
- **A selection that outlives the results.** It would let a person change Tasks they cannot see.
- **Pinyin.** It needs a dictionary and readings of ambiguous characters, in two languages.
- **Comments.** Nobody has asked for it. The second circle has room for them.

## Left for later

- Projects and Documents take over the same field and keys.
- The phone, once it lists Tasks.
