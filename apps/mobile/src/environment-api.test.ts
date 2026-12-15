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

describe("Inbox writes on a Secure channel", () => {
  const actions = {
    reply: {
      path: "/api/inbox/reply",
      run: (connection: EnvironmentConnection, canSend: () => boolean) =>
        replyInboxRequest(
          connection,
          request,
          { kind: "key", key: "1" },
          new AbortController().signal,
          canSend,
        ),
    },
    mark: {
      path: "/api/inbox/mark",
      run: (connection: EnvironmentConnection, canSend: () => boolean) =>
        markInboxEntry(connection, entry, "read", new AbortController().signal, canSend),
    },
  };
  for (const [label, { path, run }] of Object.entries(actions)) {
    it(`cancels ${label} when the initiating connection changes during admission`, async () => {
      let current = true;
      const sent = vi.fn();
      const connection: EnvironmentConnection = {
        id: "env",
        post: async (endpoint, body, _signal, beforeSend) => {
          current = false;
          beforeSend?.();
          sent(endpoint, body);
          return response(204, {});
        },
        join: vi.fn(),
      };
      await expect(run(connection, () => current)).rejects.toBeInstanceOf(InboxConnectionChanged);
      expect(sent).not.toHaveBeenCalled();
    });

    it(`sends ${label} once when the Host rejects authorization after dispatch`, async () => {
      const connection: EnvironmentConnection = {
        id: "env",
        post: vi.fn(async () => response(401, { error: "session_required" })),
        join: vi.fn(),
      };
      await expect(run(connection, () => true)).rejects.toEqual(
        new EnvironmentError(401, "session_required", { error: "session_required" }),
      );
      expect(connection.post).toHaveBeenCalledExactlyOnceWith(
        path,
        expect.any(Object),
        expect.any(AbortSignal),
        expect.any(Function),
      );
    });
  }
});

it("reads Bot stream messages with a native Response that does not expose a stream body", async () => {
  const event = { kind: "heartbeat", revision: 1, at: 200 };
  const encoder = new TextEncoder();
  const environment: EnvironmentConnection = {
    id: "env-1",
    post: async () => ({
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
    }),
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
  it("reads a split NDJSON response from the environment projection stream", async () => {
    const encoder = new TextEncoder();
    const snapshot = {
      kind: "snapshot",
      revision: 1,
      generation: 1,
      reason: "initial",
      localCore: { state: "connected", generation: 1, freshness: "fresh", lastSyncedAt: 100 },
      machines: [],
      directory: { environmentId: "env-1", name: "Mac", cores: [] },
    };
    const cursor = { generation: crypto.randomUUID(), seq: 1 };
    const raw =
      [
        { kind: "snapshot", cursor, value: snapshot },
        { kind: "caught-up", cursor },
      ]
        .map((frame) => JSON.stringify(frame))
        .join("\n") + "\n";
    const mid = Math.floor(raw.length / 2);

    let streamCalls = 0;
    const environment: EnvironmentConnection = {
      id: "env-1",
      post: async (path): Promise<EnvironmentReply> => {
        if (path === ENVIRONMENT_STREAM_PATH) {
          streamCalls += 1;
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
      join: vi.fn(),
    };

    const events = [];
    for await (const event of subscribeEnvironment(environment, new AbortController().signal)) {
      events.push(event);
    }

    expect(streamCalls).toBe(1);
    expect(events).toEqual([{ ...snapshot, incarnation: cursor.generation }]);
  });

  it("preserves authoritative revocation from channel admission", async () => {
    const environment: EnvironmentConnection = {
      id: "env-1",
      post: async () => {
        throw new AccessRefused("device_revoked");
      },
      join: vi.fn(),
    };

    const read = async () => {
      for await (const _ of subscribeEnvironment(environment, new AbortController().signal)) {
        // Yields no events
      }
    };
    await expect(read()).rejects.toBeInstanceOf(AccessRefused);
  });

  it("forwards pin, unpin, unread, and read actions through /api/inbox/mark", async () => {
    const sent: unknown[] = [];
    const environment: EnvironmentConnection = {
      id: "env",
      post: async (path, body) => {
        sent.push({ path, body });
        return response(200, { marked: true });
      },
      join: vi.fn(),
    };
    for (const action of ["pin", "unpin", "read", "unread"] as const) {
      await markInboxEntry(environment, entry, action, new AbortController().signal);
    }
    const identity = {
      reference: entry.reference,
      createdAt: entry.createdAt,
      turn: entry.turn,
      state: entry.state,
      since: entry.since,
    };
    expect(sent).toEqual([
      { path: "/api/inbox/mark", body: { mark: { action: "pin", entry: identity } } },
      { path: "/api/inbox/mark", body: { mark: { action: "unpin", entry: identity } } },
      { path: "/api/inbox/mark", body: { mark: { action: "read", entry: identity } } },
      { path: "/api/inbox/mark", body: { mark: { action: "unread", entry: identity } } },
    ]);
  });
});
