import { BotsService, DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { expect, test, vi } from "vitest";

import { attachmentUploads } from "../client.ts";

const PLACE = { botId: "bot_1", conversationId: "routine_1" };
const file = (name: string, bytes = 4) => ({
  name,
  read: vi.fn(async () => new Uint8Array(bytes)),
});
const signal = () => new AbortController().signal;

/** A computer that answers each upload when the test says so. */
async function computer() {
  const put: { readonly operationId: string; readonly answer: (error?: Error) => void }[] = [];
  const removed: string[] = [];
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.putBotAttachment, async ({ target }) => {
      if (target.case !== "new") throw new Error("unexpected target");
      const { name, operationId } = target.value;
      await new Promise<void>((resolve, reject) =>
        put.push({ operationId, answer: (error) => (error ? reject(error) : resolve()) }),
      );
      return {
        attachment: {
          id: `att_${operationId}`,
          name,
          mediaType: "image/png",
          size: 4,
          kind: name.endsWith(".log")
            ? { case: "file", value: {} }
            : { case: "image", value: { width: 1, height: 1 } },
          bytes: { case: "kept", value: {} },
        },
      };
    });
    server.handleUnary(BotsService.method.removeBotAttachment, async ({ target }) => {
      if (target.case === "one") removed.push(target.value.attachmentId);
      return { attachments: [] };
    });
  });
  return { put, removed, uploads: attachmentUploads(rpc, PLACE, "Mac mini") };
}

test("two are on their way at once, and the bytes of the next one are not read before its turn", async () => {
  const { put, uploads } = await computer();
  const files = [file("a.png"), file("b.png"), file("c.png")];
  const results = files.map((each) => uploads.upload(each, signal(), each.name));
  await vi.waitFor(() => expect(put).toHaveLength(2));
  expect(files[2]?.read).not.toHaveBeenCalled();
  put[0]?.answer();
  await expect(results[0]).resolves.toEqual({ savedAs: "att_a.png", isImage: true });
  await vi.waitFor(() => expect(put).toHaveLength(3));
  put[1]?.answer();
  put[2]?.answer();
  await expect(Promise.all(results)).resolves.toHaveLength(3);
});

test("the computer says whether it is a picture, whatever its name is", async () => {
  const { put, uploads } = await computer();
  const result = uploads.upload(file("app.log"), signal(), "a");
  await vi.waitFor(() => expect(put).toHaveLength(1));
  put[0]?.answer();
  await expect(result).resolves.toEqual({ savedAs: "att_a", isImage: false });
});

test("one that fails says why, and whether another try can go better", async () => {
  const { put, uploads } = await computer();
  const failed = uploads.upload(file("a.png"), signal(), "a");
  await vi.waitFor(() => expect(put).toHaveLength(1));
  put[0]?.answer(
    new DaemonRpcError(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.ATTACHMENT_NO_ROOM, "full"),
  );
  await expect(failed).resolves.toEqual({ problem: "Mac mini is out of space.", again: true });
  const large = uploads.upload(file("b.png", 20 * 1024 * 1024 + 1), signal(), "b");
  await expect(large).resolves.toEqual({
    problem: "This is over 20 MB. Choose a smaller one.",
    again: false,
  });
  expect(put).toHaveLength(1);
});

test("one that was taken out while it was on its way is deleted when it arrives", async () => {
  const { put, removed, uploads } = await computer();
  const taken = new AbortController();
  const result = uploads.upload(file("a.png"), taken.signal, "a");
  await vi.waitFor(() => expect(put).toHaveLength(1));
  taken.abort("taken_out");
  put[0]?.answer();
  await result;
  await vi.waitFor(() => expect(removed).toEqual(["att_a"]));
});
