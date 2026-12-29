import {
  BotAttachmentForm,
  BotAttachmentRemovedReason,
  BotsService,
  DaemonRpcError,
  StatusCode,
  SkippedBotAttachmentReason,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import {
  attachmentTrouble,
  getOutsideConversation,
  isAttachmentGone,
  putBotAttachment,
  readBotAttachment,
  removeBotAttachment,
} from "../client.ts";
import {
  botConversationItemSchema,
  MAX_MESSAGE_ATTACHMENTS,
  sendBotMessageRequestSchema,
} from "../contract.ts";

const BYTES = new Uint8Array([137, 80, 78, 71]);
const IMAGE = {
  id: "att_1",
  name: "shot.png",
  mediaType: "image/png",
  size: 4,
  kind: { case: "image", value: { width: 640, height: 480 } },
  bytes: { case: "kept", value: {} },
} as const;
const SHOWN = {
  id: "att_1",
  name: "shot.png",
  mediaType: "image/png",
  size: 4,
  kind: { type: "image", width: 640, height: 480 },
  bytes: { state: "kept" },
  quoted: false,
};

test("an attachment is uploaded for a conversation and read in both forms", async () => {
  const asked: unknown[] = [];
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.putBotAttachment, async ({ botId, target, data }) => {
      asked.push([botId, target.case, target.value, [...data]]);
      return { attachment: IMAGE };
    });
    server.handleUnary(BotsService.method.readBotAttachment, async ({ attachment, form }) => {
      asked.push([attachment?.conversationId, attachment?.attachmentId, form]);
      return { data: BYTES, mediaType: "image/jpeg" };
    });
  });
  const place = { botId: "bot_1", conversationId: "bot_1" };
  const upload = { ...place, operationId: "op_1", name: "shot.png", data: BYTES };
  await expect(putBotAttachment(rpc, upload)).resolves.toEqual(SHOWN);
  const read = await readBotAttachment(rpc, { ...place, attachmentId: "att_1", form: "preview" });
  expect(read).toEqual({ data: BYTES, mediaType: "image/jpeg" });
  await readBotAttachment(rpc, { ...place, attachmentId: "att_1", form: "original" });
  expect(asked).toEqual([
    [
      "bot_1",
      "new",
      expect.objectContaining({ conversationId: "bot_1", operationId: "op_1", name: "shot.png" }),
      [...BYTES],
    ],
    ["bot_1", "att_1", BotAttachmentForm.PREVIEW],
    ["bot_1", "att_1", BotAttachmentForm.ORIGINAL],
  ]);
});

test("removing an attachment tells what is left of it", async () => {
  const removed = {
    ...IMAGE,
    bytes: { case: "removed", value: { reason: BotAttachmentRemovedReason.BY_OWNER } },
  } as const;
  const asked: unknown[] = [];
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.removeBotAttachment, async ({ botId, target }) => {
      asked.push([botId, target.case, target.value]);
      return asked.length === 1
        ? { attachments: [removed], copiesMayRemainIn: ["Codex"] }
        : { attachments: [] };
    });
  });
  const which = { botId: "bot_1", conversationId: "routine_1", attachmentId: "att_1" };
  await expect(removeBotAttachment(rpc, which)).resolves.toEqual({
    attachment: { ...SHOWN, bytes: { state: "removed", reason: "by_owner" } },
    copiesMayRemainIn: ["Codex"],
  });
  // A staged one leaves nothing.
  await expect(removeBotAttachment(rpc, which)).resolves.toEqual({
    attachment: undefined,
    copiesMayRemainIn: [],
  });
  const one = expect.objectContaining({ conversationId: "routine_1", attachmentId: "att_1" });
  expect(asked[0]).toEqual(["bot_1", "one", one]);
});

test("a message carries every state of its attachments, and what was skipped", async () => {
  const payload = {
    kind: "user_message",
    turnId: "turn_1",
    text: "",
    source: { kind: "trusted_device" },
  };
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.getOutsideConversation, async () => ({
      items: [
        {
          kind: "user_message",
          id: "item_1",
          botId: "bot_1",
          conversationId: "group_1",
          seq: 1,
          createdAt: 5,
          payloadJson: JSON.stringify(payload),
          attachments: [
            IMAGE,
            {
              ...IMAGE,
              kind: { case: "file", value: {} },
              bytes: { case: "awaited", value: { environmentId: "env_1", computerName: "Mac" } },
              quoted: true,
            },
            {
              ...IMAGE,
              bytes: { case: "removed", value: { reason: BotAttachmentRemovedReason.NO_ROOM } },
            },
          ],
          skippedAttachments: [
            { name: "talk.ogg", reason: SkippedBotAttachmentReason.NOT_ACCEPTED },
          ],
        },
      ],
    }));
  });
  const { items } = await getOutsideConversation(rpc, "bot_1", "group_1");
  const attachments = [
    SHOWN,
    {
      ...SHOWN,
      kind: { type: "file" },
      bytes: { state: "awaited", environmentId: "env_1", computerName: "Mac" },
      quoted: true,
    },
    { ...SHOWN, bytes: { state: "removed", reason: "no_room" } },
  ];
  const skippedAttachments = [{ name: "talk.ogg", reason: "not_accepted" }];
  expect(items).toEqual([expect.objectContaining({ text: "", attachments, skippedAttachments })]);
  // The stream sends the same shape as JSON.
  expect(botConversationItemSchema.parse(items[0])).toEqual(items[0]);
});

test("a message needs words or an attachment", () => {
  const request = { botId: "bot_1", conversationId: "bot_1", operationId: "op_1", text: " " };
  const accepts = (attachmentIds?: string[]) =>
    sendBotMessageRequestSchema.safeParse({ ...request, ...(attachmentIds && { attachmentIds }) })
      .success;
  expect(accepts()).toBe(false);
  expect(accepts([])).toBe(false);
  expect(accepts(["att_1"])).toBe(true);
  const many = Array.from({ length: MAX_MESSAGE_ATTACHMENTS + 1 }, (_, n) => `att_${n}`);
  expect(accepts(many)).toBe(false);
});

test("an upload that failed says why, and offers another try only where one can help", () => {
  const refused = (code: string) => new DaemonRpcError(StatusCode.INTERNAL, code, "No.");
  const trouble = (error: unknown) => attachmentTrouble(error, "MacBook Pro");
  expect(trouble(refused("attachment_no_room"))).toEqual({
    problem: "MacBook Pro is out of space.",
    again: true,
  });
  expect(trouble(refused("attachment_too_large"))).toEqual({
    problem: "This is over 20 MB. Choose a smaller one.",
    again: false,
  });
  expect(trouble(new TypeError("offline"))).toEqual({ problem: "Not added.", again: true });
  expect(isAttachmentGone(refused("attachment_not_found"))).toBe(true);
  expect(isAttachmentGone(refused("bot_paused"))).toBe(false);
});
