---
id: 0238
title: "A Bot has more conversations with its owner, listed in Bot home"
group: Bots (decided 2026-12-29)
date: 2026-12-29
---

# 0238 A Bot has more conversations with its owner, listed in Bot home

> Amended by [0277](./0277-every-message-to-a-bot-has-an-outcome.md) (2027-01-01): a message that waits for its turn is outlined, and its line is `Waits for its turn. Iris is busy in three other conversations.` with `Edit` and `Cancel`.

> 2026-12-29, for SIGO-1476, from the spec in SIGO-1474 and [ADR-0116](../../adr/0116-work-on-a-task-is-answered-on-the-task.md). Decided by an agent; the owner has not reviewed it yet. Amends [0049](./0049-bot-model.md) (a Bot had one conversation), [0050](./0050-bot-chat-and-cards.md) (everything happened in that one), [0051](./0051-bot-home-and-sidebar.md) (what Bot home holds), [0203](./0203-bot-page-owns-its-two-cards.md) and [0225](./0225-a-calm-bot-chat-and-two-pages.md) (the words of the title row, and the one button of the phone's bar), and [0009](./0009-unread-bold-no-dot.md) (how a row says that it was not read). Boards: [`DeskBotChat`](../DeskBotChat.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html), [`BotBlocks`](../BotBlocks.dc.html).

> Amended by [0255](./0255-a-bot-says-who-it-is.md) (2026-12-31): on the desk `Conversations` is the first tab of the panel, which the name of the Bot opens. The dot stands on that name and on the tab, and `New conversation` is the first line of the list.

## Background

- **A Bot had one conversation with its owner** (0049). Every subject shared one context, which grew and mixed, and a question about refunds waited behind the work on something else.
- **ADR-0116 gives a Bot any number of Side conversations beside its Main conversation.** The owner starts one for a subject that should keep its own context. It can do all that the Main conversation can, belongs to no Task, never closes by itself, and is archived or deleted by the owner.
- **Nothing showed them.** The title row had `Tasks` and `Settings`, and Bot home had two pages.

## Decision

### Where the list is

- **A third word in the title row: `Conversations`, before `Tasks` and `Settings`.** It opens a page of Bot home, as the other two do, and a second press closes it. The words stand in the order in which they are used.
- **The sidebar keeps one row for each Bot and never opens rows under it.** A Bot stays one thing to find, with one mark.
- **The list has the name `Conversations` and one button, `New conversation`,** at the right of its heading on the desk and at the bottom of the page on the phone, in reach of the thumb.

### What the list holds

- **`Main conversation` is on top, whatever is newest.** The others follow by their last message, the newest first.
- **A row is two lines: the name, and how the newest message begins.** A conversation is named by the Bot in its first turn. Until then, and when the Bot names nothing, the first words of its first message stand there. A name the owner gave is never replaced.
- **At the end of a row stands one thing: the time of the last message, or the mark that matters more.** In this order: the red dot of `Needs you` when a card waits there, the mark of `Working` while the Bot answers there, the green dot of `Done` when it has answered and the conversation was not opened since. With the red dot the second line is in `fg`, as on every row that needs the owner.
- **Not read is the green dot of `Done`, and the name in the semibold weight (`font-semibold`, `WEB_FONT_WEIGHT.semibold`).** It is the mark that already means "finished, and you have not looked" ([words and marks](../rules/words-and-marks.md)). It is gone when the conversation is opened. This amends 0009 for this list: bold alone could not be told apart at the end of a row where a time may stand, and the dot of `Done` is a state, not a new color.
- **The word `Conversations` has the same green dot** while a conversation other than the open one is not read. Its label says how many: `Conversations, 2 not read`. On the phone the button in the bar has it.
- **Archived ones are at the end, folded into one line: `Archived`, and how many.** It is closed until it is pressed. Their names are in `fg-muted`.
- **With only the Main conversation, one sentence under its row says what another one is for:** `A new conversation keeps a subject apart. Iris still knows its rules and what it remembers.` Plain text, no box.

### A Side conversation

- **It stands in the place of the Main conversation**, with the look of any Bot conversation, as a Routine conversation does ([0233](./0233-a-routine-has-a-page-and-each-time-a-conversation.md)). Its title is its name, the place under or beside it says `Iris on Cloud computer`, and an arrow leads back to the Main conversation. The field keeps `Message Iris`: it is the same kind of talk.
- **On the desk the list stays beside it, and the open one lies on `fill-selected`.** With no Side conversation open, the row of the Main conversation is the marked one. In a narrow window the list lies over the conversation (rule M15), and choosing a row closes it. There the place is left out of the title row, so that the name has the room.
- **`New conversation` opens an empty one at once.** Its title is `New conversation`, and the page asks `What is this one about?` with one sentence: `Iris keeps it apart from your other conversations. It still knows its rules and what it remembers.` Nothing is kept until the first message is sent, so it has no row in the list, and the arrow leaves nothing behind. Until then the button `New conversation` lies on `fill-selected`, in the place of a marked row.

### What can be done with one

- **One menu: `Rename…`, `Archive`, and after a line `Delete…`.** On the desk it opens with a right click on a row, and from the name in the title row, which is a button with a small chevron. No button appears under the pointer on a row ([0230](./0230-a-row-of-agents-has-no-delete-under-the-pointer.md)). On the phone it opens with a long press on a row, and from the last button of the bar of a Side conversation. An archived one has no `Archive`. The Main conversation has no menu: it cannot be renamed, archived or deleted.
- **`Rename…` on the desk makes the name a field where it stands**, in its row or in the title row, with all of it selected. Return keeps it; Esc, and an empty field, keep the old name. On the phone it is a sheet with the name in one field and `Save`.
- **`Archive` asks nothing.** The row moves under `Archived`, and nothing is lost.
- **`Delete…` asks once and says what is lost and what stays** (rule D10): `Delete “Refunds after a partial capture”?`, then `Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay.` The button is `Delete`, in `danger`. While the Bot answers in it, the sentence also says that it stops.
- **An archived conversation is read like any other.** One line of plain text above its field says `Archived. Your next message brings it back.` There is no button to bring it back first: the message does it.

### A message that has to wait

- **Under a message of the owner that the Bot cannot answer yet stands one line that says what it waits for:** `Iris is busy in three other conversations. It answers here when one of them is done.` The Bot answers in the Main conversation and in three others at once (ADR-0116); a fourth waits and is not refused.
- **It is text in `fg-muted`, with no button and no motion.** Nothing can be done about it, and it ends by itself. The message field stays as it is, so more can be written.

### The phone

- **The list is a page, and a conversation is a page.** The bar of the Main conversation has one button more, for the conversations, before the button with `Tasks` and `Settings`. This amends rule T7 for this one page. Back from a conversation leads to the list, and Back from the list to the Main conversation; a conversation that a notification opened leads back to where the owner was.
- **The rows stand on the page** (rule T5), with the same two lines and the same marks. Rule T6 gives `Done` no mark on the phone because its group says it; this list has no groups, so the green dot stands at the end of the row here too.
- **On a wide screen these pages keep Back** and open in the right column, as every pushed page does ([0235](./0235-wide-screens-put-the-list-beside-what-is-open.md)).

## Rationale

P1 decides most of it. A subject keeps its own context and is answered while another one works, so the owner never waits behind unrelated work; what was answered elsewhere is seen from the title row without opening anything; and nothing has to be closed or tidied, because archiving is one press and a message undoes it. P2: the Bot stays one row with one mark in the sidebar, and the list of its conversations has one owner, Bot home. P3: the page of Bot home, the title with an arrow, the dialog, the menu and the state marks all exist already; the only new part is one line of text in `BotBlocks`.

## Rejected alternatives

- **Rows of conversations under the Bot in the sidebar.** The sidebar would grow with every subject, and a Bot would look like a folder. ADR-0116 keeps one row.
- **A menu from the Bot's name in the title row as the only way in.** It hides the list behind something that does not look like a button, and nothing could stay open beside the conversation.
- **Tabs above the conversation.** Five names do not fit beside `Tasks` and `Settings`, and a tab bar says that all of them matter now.
- **The Side conversation in the panel beside the Main one.** Two fields to write in, side by side, and the words land in the wrong one (as in 0233).
- **Bold alone for what is not read (0009).** At the end of the row there would be nothing to see from the corner of the eye, and the word `Conversations` cannot be bold for a part of its list.
- **A count beside `Conversations`.** A number asks to be brought to zero. The dot says "something was answered" and no more.
- **A button to bring an archived conversation back.** One more step before writing; the message is the intent.
- **A button under the pointer on each row.** 0230 took that away from the rows of agents, for the same reason: it moves what is under the pointer.
- **A dialog for `Rename…` on the desk.** The name is in sight; a dialog would cover the thing being named.
- **The names `General`, `Home` or the Bot's name for the first row.** `Main conversation` is the word of the glossary, and it says that the others are beside it.
- **The words thread, topic or session.** Comments and chat apps have threads, and a session is a word of the code.
- **On the phone, a third half in the sheet of `Tasks` and `Settings`.** A sheet lies over the conversation and is gone after a press; the list has to be a place to come back to, and its dot would be hidden behind `…`.
- **A callout box for the line that waits, or for `Archived`.** These are facts about one place, so they are plain text in that place.

## Not covered

- **The card with `Undo` for a Task that the Bot made in a conversation** (ADR-0116), and the Task conversation and Task page that follow as a second piece of work.
- **The mark on the Bot's row** in the sidebar and in the phone's list of Bots when one of its conversations is not read. It is the same green dot of `Done`; the boards `DeskShell` and `IOSBotsList` do not draw it yet.
- **`Start fresh` in a Side conversation** (SIGO-1486). `Start fresh…` in `Settings` is about the conversation that is open beside it, as ADR-0116 gives each one its own, and the question says so: `Start fresh in this conversation?` No board draws this question for a Side conversation. On the phone it is not offered in one.
- **A Side conversation that began in a topic of a chat app**: where it began is not shown in its row or its title yet.
- **The list while it loads or the computer is offline**, and more conversations than fit: the list scrolls, with `Archived` at its end.
- **iPad and iPhone Duo**: the pages follow 0235, and are not drawn there. On iPhone Duo the buttons of the bar are in the system's own column.
- **Swipes on a row of the phone.** The long press has everything.
- **Not drawn, only said here**: the menu of an archived conversation, the sentence of `Delete…` while the Bot answers there, and the keyboard under the phone's `Rename` sheet.
- **The glossary's Bot home** still says that it has two pages; it has three now.

## Superseded old decisions

- [0049](./0049-bot-model.md): "A Bot has one conversation with its owner." It has one Main conversation and any number of Side conversations.
- [0050](./0050-bot-chat-and-cards.md): what a person and a Bot do together happened "inside the Bot session". It happens in each Bot conversation.
- [0051](./0051-bot-home-and-sidebar.md): Bot home has three pages, and "no child conversations below" a Bot now means the sidebar only.
- [0203](./0203-bot-page-owns-its-two-cards.md) and [0225](./0225-a-calm-bot-chat-and-two-pages.md): "Two words at the right of the title row, `Tasks` and `Settings`." There are three. On the phone the bar of the Main conversation has two buttons.
- [0009](./0009-unread-bold-no-dot.md): in the list of a Bot's conversations, not read also has the dot of `Done`.

## Corresponding check rules

- Rules [T7 and T24](../rules/phone.md), [M22](../rules/main-window.md) and the table [Conversations of a Bot](../rules/words-and-marks.md#conversations-of-a-bot). The sample is in [sample data](../rules/sample-data.md#conversations-of-iris). `design:check` covers the boards, their tokens and the sample data.
- The lint `sigo/no-unread-dot` (0009) refuses a colored dot that an unread condition controls. The code that draws this list has to use the `Done` state mark and let that one case through the lint, with its tests (SIGO-1479).
