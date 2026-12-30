---
board: BotAttachments
---

# BotAttachments

The images and files of one message with a Bot: in the text of a Bot conversation or an Outside conversation, and above the message field while the message is written. Board [BotAttachments](../../design/BotAttachments.dc.html), mounted by [DeskBotChat](../../design/DeskBotChat.dc.html), [IOSBotChat](../../design/IOSBotChat.dc.html) and [OutsideConversation](../../design/OutsideConversation.dc.html), [decision 0237](../../design/decisions/0237-images-and-files-stand-with-their-message.md), [ADR-0124](../../adr/0124-a-bot-conversation-takes-images-and-files.md).

In code, Web and Desktop have what is in the text and has its bytes (`apps/web/src/ui/bot-attachments.tsx`, read by `apps/web/src/features/bots/bot-message-attachments.tsx`), and what is above the field (`apps/web/src/ui/bot-attachment-tray.tsx`, uploaded by `apps/web/src/features/bots/use-message-images.ts`). The field itself is `MessageComposer`, whose `images` holds the tray. The words, sizes and kept reads for every device are in `@sigo/bots` (`attachment-view.ts`, `bot-attachments.ts`).

## Structure

- In the text, from top to bottom: pictures, files, the words in their bubble, then quiet lines: where it came from, what was not added, what the model cannot do. 6px between them.
- One picture keeps its shape, at most 320 wide (phone 272) and 400 high (phone 340), so that a long screenshot does not fill the text. Several are squares of 132 (phone 94), three in a row, cut from the top. The space is taken from the width and height of the record.
- A picture without its bytes has the same place, with its name and the reason. A file is a row of at least 48px (phone 60pt): name, size or reason, the sign for saving, and a cross that asks and then removes it. On the desk the cross is there under the pointer and with the focus; its place is always kept. On a Task there is none. A long name is cut in the middle. Where a CLI may keep a copy of what was removed, one quiet line under it says so.
- Above the field: tiles of 56px (phone 72pt), each with a cross. A file, and one in trouble, is 268 wide (phone 250) with its text beside it. Under them is at most one line each for all of them and for the model.

## Variants

`platform` changes sizes, corner radius and target height. On the phone the row above the field moves sideways.

## States

- `platform`: desk / ios / android
- `state`: picture / pictures / picturesTen / file / skipped / viaLark / cannotSee / onItsWay / removedByYou / removedCopyLeft / removedForRoom / notMoved / away / outside / outsideFile / attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee

`picture` to `outsideFile` are in the text, `attached` to `attachedCannotSee` above the field. The opened picture, `Remove…`, the menu of `+` and the drop belong to the conversation boards.

Above the field on Web and Desktop, while the words answer something: `Attachments do not go with an answer. They wait for your next message.` A folder that is dropped or pasted: `A folder cannot be added. Choose the files in it.` What uploads is named by what it is: `Uploading 1 file`, and `Uploading 2 attachments` for a picture and a file. A picture that the computer cannot read becomes a file as soon as it is there.

Not on the board: a picture that was not read yet has its name in its place, and one that did not load says `Did not load. Try again` there. A file says `Saving…`, or `Not saved. Try again`, in the place of its size.

## Props mapping

| Board      | Code                   | Notes                                                       |
| ---------- | ---------------------- | ----------------------------------------------------------- |
| `platform` | -                      | Separate Web and Mobile components                          |
| `state`    | `attachments`, `lines` | From the records of the message; above the field `images`   |
| `computer` | Pending                | The computer that is named in a reason                      |
| `bare`     | -                      | Board only: the conversation has the ground and the margins |

## Tokens

- `fill-regular`, `fill-strong`: a tile without its picture, a file, the bubble
- `line`: the edge of a picture
- `surface-ground`: behind a picture
- `surface-popover`, `surface-modal`, `elevation-rest`, `elevation-overlay`: the cross on Desktop and on the phone
- `fg`, `fg-muted`, `fg-subtle`: text; on the phone never `fg-subtle`

## Accessibility

- The pictures of a message are a group with their number. Each is a button `Open <name>`; one without its bytes is an image named `<name>. <reason>`.
- A file is a button `Save <name>, <size>`, and its cross is `Remove <name>`.
- An upload, and what is said under the tiles, is a `status`. `Try again` and the cross name the picture they belong to.

## Do not

- Do not use a colored notice, a colored bar or `danger` for any of these.
- Do not draw or open a file, also not an SVG or a web page.
- Do not move the text when a picture comes.
- Do not hold back the words because one of the attachments failed.
