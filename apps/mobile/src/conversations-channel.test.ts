import { ChannelEndReason, ConversationsService, MessageKind } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { afterEach, describe, expect, test, vi } from "vitest";

const { clearMobileEnvironmentMock } = vi.hoisted(() => ({
  clearMobileEnvironmentMock: vi.fn(async () => undefined),
}));

vi.mock("./security/access-scopes.ts", () => ({
  clearMobileEnvironment: clearMobileEnvironmentMock,
}));

import { conversationsClientFor } from "./conversations-channel.ts";
import { fakeEnvironmentConnection } from "./test/environment-connection.ts";

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };

describe("Mobile ConversationsService Protobuf contract", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("Chat follows a conversation, sends replies, and reads commands over ConversationsService", async () => {
    const opened: unknown[] = [];
    const sent: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleBidiStream(ConversationsService.method.channel, async function* (requests) {
        for await (const { id, payload } of requests) {
          if (payload.case === "open") {
            opened.push(payload.value.reference);
            yield {
              id,
              payload: {
                case: "opened",
                value: {
                  conversationId: "c1",
                  entries: [
                    {
                      kind: {
                        case: "message",
                        value: { id: "m1", kind: MessageKind.ASSISTANT, text: "Ready." },
                      },
                    },
                  ],
                },
              },
            };
          } else if (payload.case === "send") {
            sent.push(payload.value.text);
            yield { id, payload: { case: "sent", value: { seq: payload.value.seq } } };
            yield {
              id,
              payload: {
                case: "entries",
                value: {
                  entries: [
                    {
                      kind: {
                        case: "message",
                        value: { id: "m2", kind: MessageKind.USER, text: payload.value.text },
                      },
                    },
                  ],
                },
              },
            };
          } else if (payload.case === "commands") {
            yield {
              id,
              payload: {
                case: "commands",
                value: {
                  seq: payload.value.seq,
                  commands: [{ name: "compact", description: "Compact conversation" }],
                },
              },
            };
          }
        }
      });
    });
    const environment = fakeEnvironmentConnection({ rpc });

    try {
      const client = conversationsClientFor(environment);
      expect(conversationsClientFor(environment)).toBe(client);
      const stop = client.watch(reference, () => undefined);

      await vi.waitFor(() => expect(client.getState(reference).status).toBe("open"));
      expect(opened).toMatchObject([reference]);
      const openedState = client.getState(reference);
      if (openedState.status !== "open") throw new Error("Expected open conversation state.");
      expect(openedState.entries).toMatchObject([{ id: "m1", kind: "assistant", text: "Ready." }]);

      await client.send(reference, "Run tests");
      expect(sent).toEqual(["Run tests"]);
      await vi.waitFor(() => {
        const current = client.getState(reference);
        expect(current.status === "open" ? current.entries : []).toHaveLength(2);
      });

      const commands = await client.commands(reference);
      expect(commands).toEqual([{ name: "compact", description: "Compact conversation" }]);

      stop();
      client.dispose();
    } finally {
      rpc.dispose();
    }
  });

  test("clears mobile environment access on access_revoked and disposes when the lease aborts", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleBidiStream(ConversationsService.method.channel, async function* (requests) {
        for await (const { payload } of requests) {
          if (payload.case !== "open") continue;
          yield {
            id: 0,
            payload: { case: "end", value: { reason: ChannelEndReason.ACCESS_REVOKED } },
          };
          return;
        }
      });
    });
    const controller = new AbortController();
    const lease = {
      scope: { origin: "https://sigo.example", environmentId: "env" },
      signal: controller.signal,
    } as NonNullable<ReturnType<typeof fakeEnvironmentConnection>["access"]>;
    const environment = fakeEnvironmentConnection({ rpc, access: lease });

    try {
      const client = conversationsClientFor(environment);
      const stop = client.watch(reference, () => undefined);

      await vi.waitFor(() =>
        expect(clearMobileEnvironmentMock).toHaveBeenCalledExactlyOnceWith(lease),
      );
      stop();
      controller.abort();
      client.dispose();
    } finally {
      rpc.dispose();
    }
  });
});
