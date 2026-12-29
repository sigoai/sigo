---
board: BotAttachments
component: apps/mobile/src/bots/bot-attachments.tsx#BotAttachments
---

# BotAttachments (phone and tablet)

The images and files of one message with a Bot, in a Bot conversation, the conversation of a Routine and an Outside conversation. Boards [BotAttachments](../../../../docs/design/BotAttachments.dc.html) and `pictureOpen` of [IOSBotChat](../../../../docs/design/IOSBotChat.dc.html), [decision 0237](../../../../docs/design/decisions/0237-images-and-files-stand-with-their-message.md), [ADR-0124](../../../../docs/adr/0124-a-bot-conversation-takes-images-and-files.md).

## Structure

- `BotAttachments`: pictures, then files, above the words. `BotSkippedAttachments`: what was not added, one quiet line each, below `via <chat app>`. `BotMessageSight`: under the last message of the owner with a picture while the model of the Bot cannot see images, with `Change model`.
- One picture keeps its shape, at most 272 wide and 340 high. Several are squares of 94, three in a row, cut from the top. The place comes from the record, so nothing moves when the picture is there.
- A file is a row of 60: its name, cut in the middle, its size, and the sign for saving. A press reads it and opens the share sheet of the system.
- `BotPictureTray` (`bot-picture-tray.tsx`): above the message field, tiles of 72 in one row that moves sideways, each with a cross. A file is 250 wide with its name, cut in the middle, and its size. One in trouble is as wide with its reason and, where it can help, `Try again`; the row comes to rest there. Under them is one line for all, and one for the model. `useBotPictures` uploads them, and the tray outlives the page: `../picture-tray.ts`, shared with the chat with an agent.
- `BotPictureViewer`: the whole screen with the name, the place in the message and `Save`, which adds the original to the photos, and under it `Remove...`, which the system asks about once. A swipe goes to the others. On iOS a pinch makes it larger.
- `LocalTaskFiles`: what the agents of a Task are handed, on its page, each as the row of a file that fills the width, also a picture. It needs no provider.
- `BotAttachmentsProvider` stands once around a conversation. It has the computer to read from and the opened picture, because a row of the list is reused while it scrolls.

## Variants

`side`: `end` for what the owner wrote, `start` for a Bot and for an Outside conversation.

## States

- `platform`: desk / ios / android
- `state`: picture / pictures / picturesTen / file / skipped / viaLark / cannotSee / onItsWay / removedByYou / removedCopyLeft / removedForRoom / notMoved / away / outside / outsideFile / attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee

- Built: picture, pictures, picturesTen, file, skipped, viaLark, cannotSee, outside, outsideFile, removedByYou, removedForRoom, notMoved, away, and the states above the field with pictures and files.
- Not built yet: onItsWay (its words are there, nothing makes the state yet).
- Above the field, not on the board: `Attachments do not go with an answer. They wait for your next message.`
- Not on the board: a picture that did not load shows its name and `Try again`, and a press reads it again. A file that was not saved says so in the place of its size.

## Props mapping

| Board      | Code                     | Notes                                                         |
| ---------- | ------------------------ | ------------------------------------------------------------- |
| `platform` | -                        | Sizes are the same; type follows the platform                 |
| `state`    | `attachments`, `skipped` | From the records of the message                               |
| `computer` | `computerName`           | Of `BotAttachmentsProvider`, for the question and the reasons |
| `bare`     | -                        | Board only                                                    |

## Tokens

- `fill-regular`: a place without its picture. `surface-ground`: behind a picture. `line`: its edge
- `fill-strong`: a file. `fg`, `fg-muted`: text and signs
- `surface-canvas`: the opened picture

## Accessibility

- The pictures are a group with their number. Each is a button `Open <name>`; one without its bytes is an image with its name and the reason.
- Above the field the pictures are a group with their number. The cross says `Remove <name>` and the button `Try again with <name>`; one without a name is `Picture <n>` or `File <n>`.
- A file is a button `Save <name>, <size>`.

## Do not

- Do not draw or open a file, also not an SVG or a web page.
- Do not write a name from outside into a path as it is; `attachment-files.ts` cleans it.
