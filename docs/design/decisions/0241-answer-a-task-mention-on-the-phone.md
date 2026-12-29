---
id: 0241
title: "A Task mention opens at the comment on the phone"
group: Mobile (decided 2026-12-30)
date: 2026-12-30
---

# 0241 A Task mention opens at the comment on the phone

[ADR-0125](../../adr/0125-what-waits-for-a-person-reaches-the-phone.md) and [0215](./0215-task-comments-threads-and-per-person-updates.md) apply to [IOSLockScreen](../IOSLockScreen.dc.html) and [IOSTaskDetail](../IOSTaskDetail.dc.html).

A tap opens the named Task. The first frame shows the sender, key and whole sentence. The description and discussion fill in around that comment. Its thread takes the reply. The field stays at the bottom, above the keyboard. A tap on Reply sends. Return makes a new line, including during composition.

The reply appears at once with Sending in place of the time. A refusal puts the words back in the field with a reason. If the Task cannot be read, the sentence stays and the person can try again. Only a fresh answer shown on screen counts as read.

When the phone needs an update, the sentence stays. The page says `Update Sigo to open this Task` and the button opens the store. A reply stays in its field for the person to send after updating.

The page answers one question at a time (P1). A notification answers nothing itself. One HTTP read supplies the page (P3). The Tasks tab still awaits a list.
