import {
  ChannelEndReason,
  ConversationsService,
  DaemonRpcError,
  DisplayMode,
  MessageKind,
  StatusCode,
  type ChannelRequest,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { describe, expect, it, vi } from "vitest";

import { createConversationsClient } from "../client.ts";

const REF = { environmentId: "env", coreId: "core", terminalId: "t1" };
const image = { type: "image/png" as const, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };

describe("ConversationsClient over ConversationsService/Channel", () => {
  it("sends every request as its typed message and settles with the typed reply", async () => {
    const received: ChannelRequest[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleBidiStream(ConversationsService.method.channel, async function* (requests) {
        for await (const request of requests) {
          received.push(request);
          const { id, payload } = request;
          switch (payload.case) {
            case "open":
              yield {
                id,
                payload: {
                  case: "opened",
                  value: {
                    conversationId: "c1",
                    more: true,
                    entries: [
                      {
                        kind: {
                          case: "message",
                          value: { id: "m1", kind: MessageKind.USER, text: "hello" },
                        },
                      },
                    ],
                  },
                },
              };
              break;
            case "send":
              yield { id, payload: { case: "sent", value: { seq: payload.value.seq } } };
              break;
            case "stop":
              yield { id, payload: { case: "stopped", value: { seq: payload.value.seq } } };
              break;
            case "answer":
              yield { id, payload: { case: "answered", value: { seq: payload.value.seq } } };
              break;
            case "setConfig":
              yield { id, payload: { case: "configSet", value: { seq: payload.value.seq } } };
              break;
            case "commands":
              yield {
                id,
                payload: {
                  case: "commands",
                  value: {
                    seq: payload.value.seq,
                    commands: [{ name: "compact", description: "Compact" }],
                  },
                },
              };
              break;
            case "suggestion":
              yield {
                id,
                payload: { case: "suggestion", value: { seq: payload.value.seq, text: "go on" } },
              };
              break;
            case "image":
              yield {
                id,
                payload: { case: "imageSaved", value: { seq: payload.value.seq, path: "/a.png" } },
              };
              break;
            case "older":
              yield {
                id,
                payload: { case: "older", value: { seq: payload.value.seq, entries: [] } },
              };
              break;
            default:
              break;
          }
        }
      });
    });
    const client = createConversationsClient({ rpc, closeDelayMs: 1 });
    const stop = client.watch(REF, () => undefined, {
      mode: "text",
      cache: { read: async () => undefined, save: () => undefined },
    });
    await vi.waitFor(() =>
      expect(client.getState(REF)).toMatchObject({
        status: "open",
        conversationId: "c1",
        older: "available",
        entries: [{ id: "m1", kind: "user", text: "hello" }],
      }),
    );
    await expect(client.send(REF, "hi")).resolves.toBe("sent");
    await expect(client.stop(REF)).resolves.toBe("stopped");
    await expect(client.answer(REF, "m1", ["shift+left", "1"])).resolves.toBe("sent");
    await expect(client.setConfig(REF, "mode", "plan")).resolves.toBe("set");
    await expect(client.commands(REF)).resolves.toEqual([
      { name: "compact", description: "Compact" },
    ]);
    await expect(client.suggestion(REF)).resolves.toBe("go on");
    await expect(client.uploadImage(REF, image)).resolves.toEqual({ path: "/a.png" });
    client.loadOlder(REF);
    await vi.waitFor(() => expect(client.getState(REF)).not.toHaveProperty("older"));
    stop();
    await vi.waitFor(() => expect(received.at(-1)?.payload.case).toBe("close"));
    expect(received.map(({ payload }) => payload)).toMatchObject([
      { case: "open", value: { reference: REF, resume: { display: { mode: DisplayMode.TEXT } } } },
      { case: "send", value: { text: "hi" } },
      { case: "stop" },
      { case: "answer", value: { entry: "m1", keys: ["shift+left", "1"] } },
      { case: "setConfig", value: { configId: "mode", value: "plan" } },
      { case: "commands" },
      { case: "suggestion" },
      {
        case: "image",
        value: { mediaType: "image/png", total: 4, offset: 0, data: image.bytes, last: true },
      },
      { case: "older" },
      { case: "close" },
    ]);
    client.dispose();
  });

  it("closes for good when the channel ends because the device lost access", async () => {
    const onEnd = vi.fn();
    const rpc = await serveTestRpc((server) => {
      server.handleBidiStream(ConversationsService.method.channel, async function* () {
        yield {
          id: 0,
          payload: { case: "end", value: { reason: ChannelEndReason.ACCESS_REVOKED } },
        };
      });
    });
    const client = createConversationsClient({ rpc, onEnd });
    client.watch(REF, () => undefined);
    await vi.waitFor(() =>
      expect(client.getState(REF)).toEqual({ status: "closed", reason: "access_revoked" }),
    );
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("access_revoked");
    client.dispose();
  });

  it("reads a refused call as lost access, and reconnects after any other failure", async () => {
    const statuses = [StatusCode.UNAVAILABLE, StatusCode.UNAUTHENTICATED];
    let calls = 0;
    const rpc = await serveTestRpc((server) => {
      // eslint-disable-next-line require-yield -- The call fails before its first response.
      server.handleBidiStream(ConversationsService.method.channel, async function* () {
        calls += 1;
        throw new DaemonRpcError(statuses.shift() ?? StatusCode.INTERNAL, "", "");
      });
    });
    const client = createConversationsClient({ rpc, reconnectBaseDelayMs: 1 });
    client.watch(REF, () => undefined);
    await vi.waitFor(() =>
      expect(client.getState(REF)).toEqual({ status: "closed", reason: "access_revoked" }),
    );
    expect(calls).toBe(2);
    client.dispose();
  });

  it("refuses a message between connections instead of losing it", async () => {
    let fail: (() => void) | undefined;
    const rpc = await serveTestRpc((server) => {
      server.handleBidiStream(ConversationsService.method.channel, async function* (requests) {
        for await (const { id } of requests) {
          yield {
            id,
            payload: {
              case: "opened",
              value: {
                conversationId: "c1",
                entries: [],
                cursor: { generation: "00000000-0000-4000-8000-000000000001", seq: 1 },
              },
            },
          };
          await new Promise<void>((resolve) => {
            fail = resolve;
          });
          throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "");
        }
      });
    });
    const lost = vi.fn();
    const client = createConversationsClient({ rpc, reconnectBaseDelayMs: 60_000 });
    client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    const inFlight = client.send(REF, "first").then(lost);
    fail?.();
    await vi.waitFor(async () =>
      expect(await Promise.race([client.send(REF, "second"), Promise.resolve()])).toBe("not_open"),
    );
    // The conversation stays readable while the client waits to reconnect, and the message waits for its transcript.
    expect(client.getState(REF).status).toBe("open");
    expect(lost).not.toHaveBeenCalled();
    client.dispose();
    await inFlight;
    expect(lost).toHaveBeenCalledWith("unknown");
  });
});
