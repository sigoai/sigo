import { expect, test, vi } from "vitest";

import type { BotAttachment, BotMessageInput } from "../contract.ts";
import { sendWithAttachments, type MessageOutcome } from "./send-message.ts";
import { createUploadTray } from "./upload-tray.ts";

const attachment = (id: string): BotAttachment => ({
  id,
  name: "a.txt",
  mediaType: "text/plain",
  size: 1,
  kind: { type: "file" },
  bytes: { state: "kept" },
  quoted: false,
});

function field() {
  const tray = createUploadTray<string>();
  let count = 0;
  tray.connect({
    upload: async () => {
      const id = `att_${String(++count)}`;
      return { savedAs: id, attachment: attachment(id) };
    },
  });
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

test("what the computer has lost is uploaded again for a new message", async () => {
  const { tray, said, send } = field();
  tray.add(["a"]);
  await send("Look", "attachments_gone");
  await send("Look", "sent");
  expect(said).toEqual([
    { text: "Look", attachments: [attachment("att_1")] },
    { text: "Look", attachments: [attachment("att_2")] },
  ]);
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
