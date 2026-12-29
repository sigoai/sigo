import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { expect, test, vi } from "vitest";

import type { BotMessageInput } from "../contract.ts";
import { messageOutcome, sendWithAttachments, type MessageOutcome } from "./send-message.ts";
import { createUploadTray } from "./upload-tray.ts";

function field() {
  const tray = createUploadTray<string>();
  let count = 0;
  tray.connect({ upload: async () => ({ savedAs: `att_${String(++count)}` }) });
  const said: BotMessageInput[] = [];
  const onGoing = vi.fn();
  const send = (text: string, outcome: MessageOutcome) =>
    sendWithAttachments(tray, {
      text,
      onGoing,
      say: async (message) => {
        said.push(message);
        return outcome;
      },
    });
  return { tray, said, onGoing, send };
}

test("a message that went without an answer goes again as the same one", async () => {
  const { tray, said, send } = field();
  tray.add(["a"]);
  await expect(send("Look", "not_sent")).resolves.toBe("not_sent");
  expect(tray.items.getState()).toMatchObject([{ savedAs: "att_1", state: "saved" }]);
  await expect(send("Look", "sent")).resolves.toBe("sent");
  expect(said[1]).toEqual(said[0]);
  expect(said[0]).toMatchObject({ text: "Look", attachmentIds: ["att_1"] });
  expect(tray.items.getState()).toEqual([]);

  // Other words are another message.
  tray.add(["b"]);
  await send("One", "not_sent");
  await send("Two", "sent");
  expect(said[3]?.operationId).not.toBe(said[2]?.operationId);
});

test("what the computer has lost is uploaded again for a new message", async () => {
  const { tray, said, send } = field();
  tray.add(["a"]);
  await send("Look", "attachments_gone");
  await send("Look", "sent");
  expect(said.map(({ attachmentIds }) => attachmentIds)).toEqual([["att_1"], ["att_2"]]);
  expect(said[1]?.operationId).not.toBe(said[0]?.operationId);
});

test("the same words alone can be meant twice", async () => {
  const { said, send } = field();
  await send("Yes", "not_sent");
  await send("Yes", "sent");
  expect(said).toEqual([{ text: "Yes" }, { text: "Yes" }]);
});

test("without a computer nothing goes, and the field stays", async () => {
  const { tray, said, onGoing, send } = field();
  tray.connect(undefined);
  tray.add(["a"]);
  await expect(send("Look", "sent")).resolves.toBe("waits");
  expect(onGoing).not.toHaveBeenCalled();
  expect(said).toEqual([]);
  expect(tray.items.getState()).toHaveLength(1);
});

test("only a computer that says so has lost what was uploaded", async () => {
  const onFailed = vi.fn();
  await expect(messageOutcome(Promise.resolve(), onFailed)).resolves.toBe("sent");
  expect(onFailed).not.toHaveBeenCalled();
  const lost = new Error("The connection was cut.");
  await expect(messageOutcome(Promise.reject(lost), onFailed)).resolves.toBe("not_sent");
  expect(onFailed).toHaveBeenCalledExactlyOnceWith(lost);
  const gone = new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.ATTACHMENT_NOT_FOUND, "Gone");
  await expect(messageOutcome(Promise.reject(gone), onFailed)).resolves.toBe("attachments_gone");
});
