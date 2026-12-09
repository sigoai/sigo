---
id: 0094
title: "iOS Chat: desktop Chat states at phone size; edits open in Changes, the request folds while typing, @ suggestions sit above the composer"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0094 iOS Chat: desktop Chat states at phone size; edits open in Changes, the request folds while typing, @ suggestions sit above the composer

## Background

Decisions [0088](./0088-chat-tool-row-states.md) to [0093](./0093-chat-running-strip.md) designed the Chat blocks, composer, view states and running strip for Desktop / Web. The iPhone has a 390px width, a system keyboard that takes about 40% of the screen, and no hover or arrow keys. Board [IOSChat](../IOSChat.dc.html) `status`, `scene`, `composer`, `activity`, `loadingOlder` and `jumpToLatest`.

## Decision

- **Same anatomy, phone sizes**: body 16 / 23, tool rows 40px at 15px, meta lines 13px, code 12–13px mono. Code blocks, command output and tables scroll sideways instead of wrapping.
- **Edit rows open the diff in Changes** ([IOSChanges](../IOSChanges.dc.html)) instead of expanding inline. They still show `+N −N`. Command output and thinking expand inline as on desktop.
- **Subagents, background finish notices and agent messages** follow [0089](./0089-chat-message-blocks.md) at these sizes.
- **Running strip** ([0093](./0093-chat-running-strip.md)) is a glass card above the composer. Agent rows wrap to two lines: type and task, then `elapsed · tokens · tools`.
- **Keyboard up**: a waiting request folds to one 44px `Waiting for reply` line above the composer. Tapping it lowers the keyboard and opens the card.
- **`@` suggestions** are a glass list above the composer with 44px rows, inserted by tap. There are no keyboard hints.
- **Images**: `+` opens the photo picker, and pasting works from the text field. Thumbnails (64px) sit inside the composer with a remove button; an uploading one shows a ring. Send waits for uploads ([0090](./0090-chat-composer-files-and-images.md)).
- **View states** follow [0091](./0091-chat-view-states.md): a skeleton, or a centered notice with 44px capsule buttons. `Open in terminal` switches to the Terminal segment. `Loading earlier messages` is a glass pill under the segmented control, and `3 new messages` floats above the composer.

## Rationale

Keeping the desktop anatomy means one data model and one set of rules. Only the places where the phone breaks them change. A diff at 390px needs the full width and file navigation that Changes already has. With the keyboard up, a full request card would leave about two lines of conversation, but the request must stay visible, so it folds rather than hides. Suggestions above the composer stay next to the text being typed, and the keyboard stays where it is.

## Superseded old decisions

None. Extends [0034](./0034-chat-ios.md) for iOS.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
