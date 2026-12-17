import { ConversationsService } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { expect, test, vi } from "vitest";

import { conversationsClientFor } from "./conversations-channel.ts";
import type { RpcEnvironmentConnection } from "./environment/connection.ts";

const reference = { environmentId: "env", coreId: "core", address: "t1" };

test("Chat follows a conversation over the connection's RPC client", async () => {
  const opened: unknown[] = [];
  const rpc = await serveTestRpc((server) => {
    server.handleBidiStream(ConversationsService.method.channel, async function* (requests) {
      for await (const { id, payload } of requests) {
        if (payload.case !== "open") continue;
        opened.push(payload.value.reference);
        yield {
          id,
          payload: { case: "opened", value: { conversationId: "c1", entries: [] } },
        };
      }
    });
  });
  const environment: RpcEnvironmentConnection = {
    id: "env",
    rpc,
    post: vi.fn(),
    join: vi.fn(async () => undefined),
  };

  const client = conversationsClientFor(environment);
  expect(conversationsClientFor(environment)).toBe(client);
  const stop = client.watch(reference, () => undefined);

  await vi.waitFor(() => expect(client.getState(reference).status).toBe("open"));
  expect(opened).toMatchObject([reference]);
  stop();
  client.dispose();
});
