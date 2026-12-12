import { streamBots } from "@sigo/bots/client";
import { BOT_CONVERSATION_PROTOCOL_VERSION } from "@sigo/bots/contract";
import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import type { InboxEntryIdentity } from "@sigo/terminals/contract";
import { describe, expect, it, vi } from "vitest";

import {
  createMobileBotTransport,
  markInboxEntry,
  replyInboxRequest,
  subscribeEnvironment,
} from "./environment-api.ts";
import {
  EnvironmentError,
  InboxConnectionChanged,
  type EnvironmentConnection,
  type EnvironmentReply,
} from "./environment/connection.ts";
import { AccessRefused } from "./environment/join.ts";

const request = {
  reference: { environmentId: "env", coreId: "core", address: "t1" },
  createdAt: 1,
  turn: 1,
  blockedAt: 2,
};

const entry: InboxEntryIdentity = { ...request, state: "blocked", since: request.blockedAt };

function response(status: number, body: object): EnvironmentReply {
  return {
    status,
    async *chunks() {
      yield new TextEncoder().encode(JSON.stringify(body));
    },
    async discard() {},
  };
}

describe("Inbox 写入只在发起时的连接上发送", () => {
  const actions = {
    快捷回复: {
      path: "/api/inbox/reply",
      run: (environment: EnvironmentConnection, canSend: () => boolean) =>
        replyInboxRequest(
          environment,
          request,
          { kind: "key", key: "1" },
          new AbortController().signal,
          canSend,
        ),
    },
    标记: {
      path: "/api/inbox/mark",
      run: (environment: EnvironmentConnection, canSend: () => boolean) =>
        markInboxEntry(environment, entry, "read", new AbortController().signal, canSend),
    },
  };
  for (const [label, { path, run }] of Object.entries(actions)) {
    it.each([
      { during: "签名", expected: [] },
      { during: "401 后重新接入", expected: [path] },
      { during: "中继握手", expected: [] },
      { during: "同一连接上的 401 重试", expected: [path, path] },
    ])(`${label}在$during 时只向原连接发送`, async ({ during, expected }) => {
      const started = Symbol();
      let connection = started;
      const reconnect = () => {
        connection = Symbol();
      };
      const dispatched: string[] = [];
      const environment: EnvironmentConnection = {
        id: "env",
        device: async () => ({
          key: { kty: "EC", crv: "P-256", x: "x", y: "y" },
          sign: async () => {
            if (during === "签名") reconnect();
            return new Uint8Array(64);
          },
        }),
        post: async (endpoint, _body, _signal, beforeSend) => {
          if (endpoint === "/api/challenge") return response(200, { challenge: "a".repeat(43) });
          if (during === "中继握手") reconnect();
          beforeSend?.();
          dispatched.push(endpoint);
          return dispatched.length === 1 && during !== "签名"
            ? response(401, {})
            : response(200, { status: "sent", agent: null });
        },
        lease: () => ({ session: null, post: environment.post }),
        join: async () => {
          if (during === "401 后重新接入") reconnect();
        },
      };
      const completed = await run(environment, () => connection === started).then(
        () => true,
        (error: unknown) => {
          if (error instanceof InboxConnectionChanged) return false;
          throw error;
        },
      );
      expect(completed).toBe(during === "同一连接上的 401 重试");
      expect(dispatched).toEqual(expected);
    });
  }
});

it("reads Bot stream messages with a native Response that does not expose a stream body", async () => {
  const event = { kind: "heartbeat", revision: 1, at: 200 };
  const encoder = new TextEncoder();
  const environment: EnvironmentConnection = {
    id: "env-1",
    device: async () => ({
      key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
      sign: async () => new Uint8Array(64),
    }),
    post: async (path) =>
      path === "/api/challenge"
        ? response(200, { challenge: "c".repeat(43) })
        : {
            status: 200,
            async *chunks() {
              yield encoder.encode(
                JSON.stringify({
                  kind: "snapshot",
                  protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
                  environmentId: "env-1",
                  revision: 0,
                  bots: [],
                }) + "\n",
              );
              yield encoder.encode(JSON.stringify(event) + "\n");
            },
            discard: async () => undefined,
          },
    lease: () => ({ session: null, post: environment.post }),
    join: async () => undefined,
  };
  const onEvent = vi.fn();
  vi.stubGlobal(
    "Response",
    class NativeResponse extends Response {
      constructor(_body: BodyInit | null, init: ResponseInit) {
        super(null, init);
      }
    },
  );
  try {
    await streamBots(createMobileBotTransport(environment), { onEvent });
    expect(onEvent).toHaveBeenCalledWith(event);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("subscribeEnvironment", () => {
  it("按分块 NDJSON 解析 /api/environment/stream，401 后先 join 再重试一次", async () => {
    const encoder = new TextEncoder();
    const snapshot = JSON.stringify({
      kind: "snapshot",
      revision: 1,
      generation: 1,
      reason: "initial",
      localCore: { state: "connected", generation: 1, freshness: "fresh", lastSyncedAt: 100 },
      machines: [],
      directory: { environmentId: "env-1", name: "Mac", cores: [] },
    });
    const heartbeat = JSON.stringify({ kind: "heartbeat", revision: 1, generation: 1, at: 200 });
    const raw = `${snapshot}\n${heartbeat}\n`;
    const mid = Math.floor(raw.length / 2);

    let streamCalls = 0;
    const join = vi.fn().mockResolvedValue(undefined);
    const environment: EnvironmentConnection = {
      id: "env-1",
      device: async () => ({
        key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
        sign: async () => new Uint8Array(64),
      }),
      post: async (path): Promise<EnvironmentReply> => {
        if (path === "/api/challenge") return response(200, { challenge: "c".repeat(43) });
        if (path === ENVIRONMENT_STREAM_PATH) {
          streamCalls += 1;
          if (streamCalls === 1) return response(401, { error: "session_required" });
          return {
            status: 200,
            async *chunks() {
              yield encoder.encode(raw.slice(0, mid));
              yield encoder.encode(raw.slice(mid));
            },
            discard: async () => undefined,
          };
        }
        return response(404, { error: "not_found" });
      },
      lease: () => ({ session: null, post: environment.post }),
      join,
    };

    const events = [];
    for await (const event of subscribeEnvironment(environment, new AbortController().signal)) {
      events.push(event);
    }

    expect(join).toHaveBeenCalledTimes(1);
    expect(streamCalls).toBe(2);
    expect(events.map((e) => e.kind)).toEqual(["snapshot", "heartbeat"]);
  });

  it("设备被撤销时 join 抛 AccessRefused 直接透传给调用方", async () => {
    const environment: EnvironmentConnection = {
      id: "env-1",
      device: async () => ({
        key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
        sign: async () => new Uint8Array(64),
      }),
      post: async (path) =>
        path === "/api/challenge"
          ? response(200, { challenge: "c".repeat(43) })
          : response(401, { error: "session_required" }),
      lease: () => ({ session: null, post: environment.post }),
      join: async () => {
        throw new AccessRefused("device_revoked");
      },
    };

    const read = async () => {
      for await (const _ of subscribeEnvironment(environment, new AbortController().signal)) {
        // Yields no events
      }
    };
    await expect(read()).rejects.toBeInstanceOf(AccessRefused);
    expect(new EnvironmentError(401).status).toBe(401);
  });
});
