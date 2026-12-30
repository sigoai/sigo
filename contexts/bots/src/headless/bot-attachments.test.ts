import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { expect, test, vi } from "vitest";

import { botAttachmentQueryOptions, readBotAttachmentOnce, resetBotClientState } from "./index.ts";

const environmentKey = "transfer:computer_a";
const BYTES = new Uint8Array([137, 80, 78, 71]);

function place(answer: () => unknown = () => ({ data: BYTES, mediaType: "image/png" })) {
  const reply = vi.fn(answer);
  const rpc = createFakeRpcClient(() => reply());
  return {
    reply,
    place: { target: { environmentKey, rpc }, botId: "bot_1", conversationId: "group_1" },
  };
}

test("what was shown once is not read again, also after the conversation is refreshed", async () => {
  const queries = createTestQueryClient();
  const { place: from, reply } = place();
  const options = botAttachmentQueryOptions(from, "att_1", "preview");
  const first = await queries.fetchQuery(options);
  await queries.invalidateQueries();
  expect(await queries.fetchQuery(options)).toBe(first);
  expect(first).toEqual({ data: BYTES, mediaType: "image/png" });
  expect(reply).toHaveBeenCalledTimes(1);
});

test("the picture that is open and the one that is saved are read once; the preview is another form", async () => {
  const queries = createTestQueryClient();
  const { place: from, reply } = place();
  await queries.fetchQuery(botAttachmentQueryOptions(from, "att_1", "original"));
  await readBotAttachmentOnce(queries, from, "att_1");
  expect(reply).toHaveBeenCalledTimes(1);
  await queries.fetchQuery(botAttachmentQueryOptions(from, "att_1", "preview"));
  expect(reply).toHaveBeenCalledTimes(2);
});

test("a failed read is not kept, and what a device keeps goes when its trust ends", async () => {
  const queries = createTestQueryClient();
  let broken = true;
  const { place: from } = place(() => {
    if (broken) throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone");
    return { data: BYTES, mediaType: "image/png" };
  });
  const { queryKey } = botAttachmentQueryOptions(from, "att_1", "original");
  await expect(readBotAttachmentOnce(queries, from, "att_1")).rejects.toThrow("gone");
  broken = false;
  await readBotAttachmentOnce(queries, from, "att_1");
  expect(queries.getQueryData(queryKey)).toBeDefined();
  resetBotClientState(queries, environmentKey);
  expect(queries.getQueryData(queryKey)).toBeUndefined();
});
