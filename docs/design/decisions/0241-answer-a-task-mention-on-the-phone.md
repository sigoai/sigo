---
id: 0241
title: "A Task mention opens at the comment on the phone"
group: Mobile (decided 2026-12-30)
date: 2026-12-30
---

# 0241 A Task mention opens at the comment on the phone

[ADR-0125](../../adr/0125-what-waits-for-a-person-reaches-the-phone.md) and [0215](./0215-task-comments.md) apply to [IOSLockScreen](../IOSLockScreen.dc.html) and [IOSTaskDetail](../IOSTaskDetail.dc.html).

A tap opens the named Task. The first frame shows the sender, key and whole sentence. The description and discussion fill in around that comment. Its thread takes the reply. The field stays at the bottom, above the keyboard. A tap on Reply sends. Return makes a new line, including during composition.

One assignment says who gave you the Task, its key and title. It opens at the title and description. The field starts a new discussion and Send posts the first comment. Several assignments due together in the same Workspace ring once and open Needs you, where each Task has its own row. Mentions still open their own comments.

The phone keeps a draft for each thread. A reply appears at once with Sending in place of the time. Offline, the page shows the last Task it read and when. A reply says `Sends when you are online` until it goes out, even after the app starts again. A refusal puts the words back in the field before anything typed since, with the reason underneath.

If the phone has never read the Task, the sentence stays and the person can try again. Only a fresh answer shown on screen counts as read. When the comment or Task is deleted or the person has left the Workspace, the page says what happened and offers `Copy text` for the unsent words.

When the phone needs an update, the sentence stays. The page says `Update Sigo to open this Task` and the button opens the store. A reply stays in its field for the person to send after updating.

A Document mention opens the same reply field at its comment. The phone shows the title, the quoted words and that one thread. It says `Open the full Document on your computer.` When the words are gone or the location is unavailable, the saved quote stays. Only the thread shown counts as read. A deleted Document or lost access leaves the unsent words available to copy.

The page answers one question at a time (P1). A notification answers nothing itself. One HTTP read supplies the page (P3). The Tasks tab still awaits a list.
