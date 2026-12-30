---
id: 0234
title: "The phone starts with Terminals: every agent by what it waits for, and answers only inside the agent"
group: Mobile (decided 2026-12-29)
date: 2026-12-29
---

# 0234 The phone starts with Terminals: every agent by what it waits for, and answers only inside the agent

> 2026-12-29, decided by the owner after four rounds of questions and seven drafts. The phone was thought through again from how it is used, not from what was drawn before. Replaces [0177](./0177-the-phone-follows-the-same-line.md) for the phone and [0202](./0202-the-phone-spaces-page.md). Built for the phones on 2026-12-29; `As built` says where the app differs. [0243](./0243-the-phones-side-menu-and-several-accounts.md) put the side menu in the place of the sheet of the Spaces on 2026-12-30; the text here says how it is since then. Boards: [`PhoneTabs`](../PhoneTabs.dc.html), [`PhoneTerminals`](../PhoneTerminals.dc.html) with [`IOSInbox`](../IOSInbox.dc.html) and [`AndroidInbox`](../AndroidInbox.dc.html), [`IOSSpaces`](../IOSSpaces.dc.html), [`IOSCompose`](../IOSCompose.dc.html), [`IOSSearch`](../IOSSearch.dc.html), [`IOSChat`](../IOSChat.dc.html), [`IOSTerminal`](../IOSTerminal.dc.html), [`IOSBotsList`](../IOSBotsList.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html), [`IOSLockScreen`](../IOSLockScreen.dc.html), [`IOSSettings`](../IOSSettings.dc.html).

## Background

- **Agents run while their owner is away.** The phone is taken out because it said something: the way in is a notification, seldom the app itself.
- **0177 put an answer on the first page**, on one full card, with everything else under it. The owner answers in the app and wants to read before answering, so the card stood in front of a list that mattered more.
- **The third tab listed places.** Away from the desk nobody goes through places; a place narrows the list of agents, and that is all it has to do.
- **The page had no face.** Large titles, gray grounds and white cards took the first quarter of the screen and could have belonged to any app.

## Decision

### The places

- **`Terminals`, `Bots` and `Tasks`**, and Search as a round button of its own beside the tabs. On Android Search is in the app bar. The word is the one of the desktop, where a new one is made with `New terminal`; `Agents` would be too close to `Bots`.
- **`Tasks` is the third tab, as a placeholder** ([`IOSTasks`](../IOSTasks.dc.html)). The phone opens one Task from a mention or assignment ([0242](./0242-answer-a-task-mention-on-the-phone.md)). The list is still on the computer ([ADR-0115](../../adr/0115-a-workspace-task-is-worked-on-a-computer.md)), so its page says that they are on the computer, and has no button and no number. The list of Tasks takes its place once the phone has a list, and then no tab has to move. The owner chose this on 2026-12-29, after two tabs had been drawn first.
- **`Terminals` and `Bots` have a red number each**: how many agents wait, and how many Bots. It is hidden at zero.
- The icons are thin lines, and filled when chosen. The tab bar is the system's.

### Terminals

- **No large title.** The first line is the round button of the side menu, the name of what is shown, `All Spaces`, and `+` at the right. The list begins right under it.
- **Every agent of every computer, in the groups and the order of the desktop**: `Needs you`, `Done`, `Working`, `Idle`. An empty group is not drawn. `Idle` starts folded and opens only by hand ([0231](./0231-agent-groups-fold-only-by-hand.md)).
- **A row is the mark, the name with its Space, and the newest sentence under it**, in one line (2026-12-30, the owner; before, up to two lines): the question, the result, or what the agent said last in this turn, and `Thinking` until it says something. An agent at rest that has said nothing, such as a new session, says `Ready` (2026-12-30, the owner: an empty line looked broken). Tool calls are not shown. At the right is the time, or the moving dots while it works.
- **The red dot stands on the corner of the mark.** It is the same place on a Bot, on the button of the side menu when something waits in another Space, and on the tab.
- **Rows stand on the page, without a card and without lines between them**, 20pt from both edges.
- **A Space has its mark of 3 by 3 dots** in its own color, the one of the desktop sidebar (`SpaceMark`). These dots, the light over a question and the faces of the Bots are what makes the app look like Sigo. The logo itself is not on the page.
- **What people ask stands under `Needs you` too**, with their letter: an invitation, or somebody who wants to come in. Its row opens a sheet with one decision.
- **Task mentions and assignments stand beside invitations** ([0242](./0242-answer-a-task-mention-on-the-phone.md)). The oldest wait comes first across Workspaces. Each row gives the author, Task key, title and the start of the comment. It opens that comment. An assignment names the person who gave you the Task, its key and title, and opens at the description. When a Workspace has more than 50, the list shows its total and the next Task appears when one is read.
- **A tap opens the agent. Nothing is answered in the list**, except by a long press ([0014](./0014-swipe-harmless-actions-only.md) still holds for a swipe).

### Choosing a Space

- **The side menu lists them** ([0243](./0243-the-phones-side-menu-and-several-accounts.md)): `All Spaces`, then every Space under its computer. A tap narrows the list to it. The menu says where something waits.
- **What belongs to places is in the menu too**: `New Space` and `Add computer`. Its foot is the person and leads to Settings ([0236](./0236-settings-on-the-phone-have-the-pages-of-desktop.md)).
- **With a Space chosen, the rows leave its name out, plain shells are listed too** under `Other terminals`, and `…` beside `+` holds what belongs to the Space: `Changes`, `Files`, `Rename…`, `Close Space…`. There is no page of a Space any more; `IOSSpaceDetail` is gone.

### Starting something

- **`+` on Terminals is one sentence**: what to do, who does it and where. Both are already chosen: as last time, or the Space that the list shows. A picture can be added and the sentence can be spoken. Sending opens a new terminal and leads to its chat.
- **`+` on Bots makes a Bot.** `Hand something off` above the tabs is gone, with its words.

### Inside an agent

- **A notification opens the chat with the question at the bottom**, in the card with the message field. A dotted light lies over the card while the agent waits, as over the front tab of the desktop.
- **Options are soft blocks**, whole words, all alike, without lines between them.
- **After an answer nothing jumps.** A row above the message field says what waits next, `Next, 2 left`, or leads back to Terminals when nothing does. The agents come first, then the Bots that wait, and a Bot counts once however much it asks.
- **A result is one card**: one sentence, a picture when there is one, and how many files changed. `Looks good` closes it. `Change something…` opens the message field. The code is one press away and never in the way.
- **The bar says who and where at the left**: the mark, the name, the Space. Back and `…` are plain, without glass circles.
- **With nothing written the microphone is in the place of Send**, in every message field.

### Bots

- **A list of chats in a fixed order**, the one in which the Bots were made, so each is where it was. A Bot says in one sentence what it asks or does.
- **The first page of the phone is not theirs.** What a Bot asks counts on its own tab.

### Notifications

- **The lock screen has no answers.** A notification says who, where and the whole sentence, and a tap opens it. So nothing is pressed that was not read whole.
- **What needs you and errors always come through.** What is done has a switch.
- **`Stay quiet while I use my Mac`** holds back what is done while the Mac is in use. The Mac counts as left when it is locked, asleep, or untouched for five minutes.
- **Several that finish one after the other are one notification**: `2 agents are done`.
- **The live activity stays**: how many wait and the first of them, without buttons. A tap opens the list.

## As built

- **Back is the system's button**, which iOS 26 draws as a circle of glass. An app cannot take the glass away and keep the swipe and the long press of the system's own button.
- **The `…` of a Space has no `Files`.** The phone has no page with the files of a Space.
- **Search finds agents, Spaces, Bots and Settings, not plain shells**, and `Recent` is what was opened on this phone. The computers send neither.
- **The message box moves the last lines of the terminal up**, so the question it answers stays in sight. The terminal keeps its size.
- **A long press on the terminal opens the text of its screen**, of which a part can be selected and copied. The view that draws a terminal cannot do that itself.
- **On iOS a drag scrolls a full-screen program too**, and `Go to the end` leads back. Android has neither yet.
- **The newest sentence of a row** is the question of the Inbox entry, or what was said last from the chat's `Watch` with the newest four rows, while the list is open ([ADR-0102](../../adr/0102-one-chat-state-computed-by-the-host.md)). An agent that works and has said nothing says `Thinking`, and one at rest says `Ready`. Only until the chat answers, or where it cannot be read, the second line stays empty, so that all rows are equally high.
- **The result card starts with its files.** The computer sends neither a sentence nor a picture for a finished turn.
- **Android was written with the iPhone and has not been seen on a device.**

## Rationale

The phone is taken out for a minute, because something asks. So the question is one tap from the notification and in reach of the thumb. Every agent has one row in one list, whatever it does, and nothing has to be looked for on a second page. Groups, words, marks and the order are those of the desktop, so whoever knows one knows the other.

## Rejected alternatives

- **Answering on the first page or on the lock screen.** One press less, and an answer to a question of which only a line was read.
- **`Agents` as the name of the first tab.** Beside `Bots` it is the same thing twice.
- **A tab for Spaces.** It answers where, and the question on a phone is who.
- **Search as a third tab.** It is an action, not a place, and stood in the row as if it were one.
- **The logo in the corner.** It says nothing on a phone that has just opened the app with that logo.
- **A heading such as `When you are away`** in the settings. Nobody could tell what it does. The switch now says it in one sentence.
- **Deciding that the computer was left when the phone opens the app.** People look at the phone at their desk too.

## Not covered

- **iPad and iPhone Duo** are in [0235](./0235-wide-screens-put-the-list-beside-what-is-open.md).
- **Pages of rows** (a Routine, Changes, Explainers) keep the gray ground with white cards. `Explainers`, `Connectors` and the pages of the first run still have glass circles in their bar.

## Superseded old decisions

- [0177](./0177-the-phone-follows-the-same-line.md), for the phone: `Home`, its title and its card that is answered in place, the three tabs, and `Hand something off` above them. Marks stay as they are there.
- [0202](./0202-the-phone-spaces-page.md): the tab `Spaces`, its filter by computer and the page of a Space.
- [0201](./0201-the-phone-computers-page.md): the page itself. Worktrees indented under their Space, Remote machines with a list of their own, the order of the rows and the gray line for a lost connection hold in the side menu.
- [0126](./0126-mobile-native-pinned-navigation-bars.md): large titles on root screens and the name in the middle of the bar. Bars stay pinned and are the system's.
- [0200](./0200-terminal-input-like-herdr.md): the 12pt between the key bar and the edges, which is 16pt, like the cards; and that the message box covers the end of the terminal, whose last lines now move up.
- [0013](./0013-quick-reply.md), [0053](./0053-mobile-bots.md), [0057](./0057-mobile-inbox-cards-match-desktop.md): answering from the lock screen.
- [0169](./0169-one-main-line-and-home.md): a finished turn on the phone offers `Looks good` and `Change something…` instead of the next steps of the desktop.

## Corresponding check rules

- [Rules: phone and tablet](../rules/phone.md) and [answering](../rules/answering.md). `design:check` covers the boards, their tokens and the sample data.
