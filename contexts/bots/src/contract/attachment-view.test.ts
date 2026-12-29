import { expect, test } from "vitest";

import {
  attachmentParts,
  attachmentSize,
  copyLeft,
  cutAttachmentName,
  lastPictureMessage,
  outsideMessages,
  pictureFact,
  pictureSize,
  missingBytesReason,
  missingPictureReason,
  outOfSpace,
  removeAttachmentQuestion,
  skippedAttachmentLines,
  uploadingAttachments,
  type BotAttachment,
  type BotConversationItem,
} from "../contract.ts";

const picture = {
  id: "att_1",
  name: "safari-pay.png",
  mediaType: "image/png",
  size: 421_888,
  kind: { type: "image", width: 1440, height: 900 },
  bytes: { state: "kept" },
  quoted: false,
} as const;
const file: BotAttachment = { ...picture, id: "att_2", name: "a.svg", kind: { type: "file" } };

test("the pictures and the files of a message keep their order, and only an image is a picture", () => {
  const second = { ...picture, id: "att_3" };
  expect(attachmentParts([file, picture, second])).toEqual({
    pictures: [picture, second],
    files: [file],
  });
  expect(attachmentParts(undefined)).toEqual({ pictures: [], files: [] });
});

// The Bot is told the same: `readable_size` in crates/sigo-bots has the same numbers in its test.
test("a size is short, and a picture says its own", () => {
  expect(
    [0, 999, 1024, 86_016, 1_048_570, 1_258_291, 20 * 1024 * 1024].map(attachmentSize),
  ).toEqual(["0 B", "999 B", "1 KB", "84 KB", "1 MB", "1.2 MB", "20 MB"]);
  expect(pictureFact(picture)).toBe("1440 \u00d7 900 \u00b7 412 KB");
});

test("a long name is cut in the middle and keeps its end", () => {
  expect(cutAttachmentName("receipts-december.csv", 34)).toBe("receipts-december.csv");
  expect(
    cutAttachmentName("receipts-that-support-heard-about-after-the-webhook-retry.csv", 34),
  ).toBe("receipts-that-support\u2026ok-retry.csv");
  // Never half of a character.
  expect(cutAttachmentName("\u{1f600}".repeat(40), 34)).toBe(
    `${"\u{1f600}".repeat(21)}\u2026${"\u{1f600}".repeat(12)}`,
  );
});

test("one picture keeps its shape inside its place, is never enlarged, and stays pressable", () => {
  const most = { width: 320, height: 400 };
  const size = (width: number, height: number) => pictureSize({ width, height }, most);
  expect(size(1440, 900)).toEqual({ width: 320, height: 200 });
  expect(size(1170, 2532)).toEqual({ width: 185, height: 400 });
  expect(size(200, 100)).toEqual({ width: 200, height: 100 });
  expect(size(1, 1)).toEqual({ width: 44, height: 44 });
  expect(size(100, 9000)).toEqual({ width: 44, height: 400 });
  expect(size(9000, 10)).toEqual({ width: 320, height: 44 });
});

test("a picture that is not there says why, and removing one says from where", () => {
  const why = (bytes: BotAttachment["bytes"]) => missingBytesReason({ ...picture, bytes });
  expect(why({ state: "kept" })).toBeUndefined();
  expect(why({ state: "awaited", environmentId: "env_1", computerName: "MacBook Pro" })).toBe(
    "On its way from MacBook Pro",
  );
  expect(why({ state: "removed", reason: "by_owner" })).toBe("Removed by you");
  expect(why({ state: "removed", reason: "no_room" })).toBe("Removed to make room");
  expect(why({ state: "removed", reason: "not_moved" })).toBe("Not moved");
  expect(
    removeAttachmentQuestion({
      attachment: picture,
      botName: "Iris",
      computerName: "Cloud computer",
      own: true,
    }),
  ).toEqual({
    title: "Remove this picture?",
    body: "It is deleted from the Cloud computer for good, and Iris no longer sees it. Your message stays.",
  });
  expect(
    removeAttachmentQuestion({
      attachment: file,
      botName: "Iris",
      computerName: "Mac mini",
      own: false,
    }),
  ).toEqual({
    title: "Remove this file?",
    body: "It is deleted from Mac mini for good, and Iris can no longer read it. The message stays.",
  });
  expect([[], ["Codex"], ["Claude Code", "Codex"]].map(copyLeft)).toEqual([
    undefined,
    "Codex may keep a copy in its history.",
    "Claude Code and Codex may keep a copy in their history.",
  ]);
  expect(["Cloud computer", "This computer", "leen-mbp"].map(outOfSpace)).toEqual([
    "The Cloud computer is out of space.",
    "This computer is out of space.",
    "leen-mbp is out of space.",
  ]);
});

test("while the computer is offline a picture says when it shows, unless its bytes are gone", () => {
  const why = (name: string, online: boolean, bytes: BotAttachment["bytes"] = { state: "kept" }) =>
    missingPictureReason({ ...picture, bytes }, { name, online });
  expect(why("Mac mini", true)).toBeUndefined();
  expect(why("Mac mini", false)).toBe("Shows when Mac mini is online");
  expect(why("This computer", false)).toBe("Shows when this computer is online");
  expect(why("Mac mini", false, { state: "removed", reason: "not_moved" })).toBe("Not moved");
});

test("each skipped attachment says why, and those over the limit are counted once", () => {
  const lines = skippedAttachmentLines(
    [
      { name: "pay-click.mov", reason: "not_accepted" },
      { name: "note.OGG", reason: "not_accepted" },
      { name: "dance.tgs", reason: "not_accepted" },
      { name: "a.png", reason: "too_many" },
      { name: "safari-trace.zip", reason: "too_large" },
      { name: "", reason: "not_downloaded" },
      { name: "b.png", reason: "too_many" },
      { name: "c.png", reason: "not_permitted" },
      { name: "d.png", reason: "not_saved" },
      { name: "e.png", reason: "no_room" },
    ],
    { botName: "Iris", computerName: "Mac mini", chatApp: "Lark" },
  );
  expect(lines).toEqual([
    { name: "pay-click.mov", text: "was not added. Iris does not take videos." },
    { name: "note.OGG", text: "was not added. Iris does not take voice messages." },
    { name: "dance.tgs", text: "was not added. Iris does not take this type." },
    { name: "safari-trace.zip", text: "was not added. It is over 20 MB." },
    { name: "One attachment", text: "was not added. Lark did not send it." },
    { name: "c.png", text: "was not added. Lark does not let Iris read it." },
    { name: "d.png", text: "was not added. It could not be saved on Mac mini. Send it again." },
    { name: "e.png", text: "was not added. Mac mini is out of space." },
    { name: "2 more", text: "were not added. A message takes up to 10 attachments." },
  ]);
  const one = skippedAttachmentLines(
    [
      { name: "x", reason: "too_many" },
      { name: "y.png", reason: "not_downloaded" },
    ],
    { botName: "Iris", computerName: "Mac mini" },
  );
  expect(one).toEqual([
    { name: "y.png", text: "was not added. The chat app did not send it." },
    { name: "1 more", text: "was not added. A message takes up to 10 attachments." },
  ]);
  expect(skippedAttachmentLines(undefined, { botName: "Iris", computerName: "Mac mini" })).toEqual(
    [],
  );
});

test("a message of an Outside conversation hands on what came with it", () => {
  const skipped = [{ name: "talk.ogg", reason: "not_accepted" }] as const;
  const common = { botId: "bot_1", conversationId: "group_1", turnId: "turn_1", createdAt: 5 };
  const [asked, answered] = outsideMessages(
    {
      items: [
        {
          ...common,
          kind: "user_message",
          id: "item_1",
          seq: 1,
          text: "",
          source: { kind: "untrusted", label: "#eng" },
          speaker: "Mei",
          attachments: [picture],
          skippedAttachments: skipped,
        },
        { ...common, kind: "assistant_message", id: "item_2", seq: 2, parts: [] },
      ],
      activeTurn: null,
      compactedThroughSeq: 0,
    },
    "Iris",
  );
  expect(asked).toMatchObject({ text: "", attachments: [picture], skippedAttachments: skipped });
  expect(answered).toMatchObject({ attachments: [], skippedAttachments: [] });
});

test("the last message of the owner that still has a picture says what the model cannot do", () => {
  const common = { botId: "bot_1", conversationId: "conv_1", turnId: "turn_1", createdAt: 5 };
  const said = (id: string, attachments: readonly BotAttachment[]): BotConversationItem => ({
    ...common,
    kind: "user_message",
    id,
    seq: 1,
    text: "Look",
    source: { kind: "trusted_device" },
    attachments,
  });
  const removed: BotAttachment = { ...picture, bytes: { state: "removed", reason: "by_owner" } };
  const answered: BotConversationItem = {
    ...common,
    kind: "assistant_message",
    id: "answer",
    seq: 2,
    parts: [],
    attachments: [picture],
  };
  const items = [said("a", [picture]), said("b", [file, picture]), said("c", [removed, file])];
  expect(lastPictureMessage([...items, answered, said("d", [])])).toBe("b");
  expect(lastPictureMessage([said("c", [removed]), answered])).toBeUndefined();
});

test("what uploads is named by what it is", () => {
  expect(uploadingAttachments({ images: 1, files: 0 }, false)).toBe("Uploading 1 image");
  expect(uploadingAttachments({ images: 0, files: 2 }, false)).toBe("Uploading 2 files");
  expect(uploadingAttachments({ images: 1, files: 1 }, true)).toBe(
    "Uploading 2 attachments. It is sent when that is done.",
  );
});
