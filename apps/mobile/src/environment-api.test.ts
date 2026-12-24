import {
  DaemonRpcError,
  InboxMarkAction,
  InboxRequestStatus,
  InboxService,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { environmentTopic } from "@sigo/environment/client";
import { InboxResume, ProtoInboxUnauthorizedError } from "@sigo/terminals/client";
import type { InboxEntryIdentity } from "@sigo/terminals/contract";
import { describe, expect, it, vi } from "vitest";

import {
  markInboxEntry,
  replyInboxRequest,
  subscribeEnvironment,
  subscribeInbox,
} from "./environment-api.ts";
import { InboxConnectionChanged, type EnvironmentConnection } from "./environment/connection.ts";
import { AccessRefused } from "./environment/join.ts";
import { fakeEnvironmentConnection, serveEnvironment } from "./test/environment-connection.ts";

const request = {
  reference: { environmentId: "env", coreId: "core", terminalId: "t1" },
  createdAt: 1,
  turn: 1,
  blockedAt: 2,
};

const entry: InboxEntryIdentity = { ...request, state: "needs_you", since: request.blockedAt };
const { signal } = new AbortController();

describe("Inbox writes on a Secure channel", () => {
  const actions = {
    reply: {
      serve: (server: DaemonRpcServer, handle: () => void) =>
        server.handleUnary(InboxService.method.replyInbox, () => {
          handle();
          return { status: InboxRequestStatus.SENT };
        }),
      run: (connection: EnvironmentConnection, canSend: () => boolean) =>
        replyInboxRequest(connection, request, { kind: "key", key: "1" }, signal, canSend),
    },
    mark: {
      serve: (server: DaemonRpcServer, handle: () => void) =>
        server.handleUnary(InboxService.method.markInbox, () => {
          handle();
          return {};
        }),
      run: (connection: EnvironmentConnection, canSend: () => boolean) =>
        markInboxEntry(connection, entry, "read", signal, canSend),
    },
  };
  it("a reply tells the computer which question was on screen", async () => {
    const questions: string[] = [];
    const connection = await serveEnvironment((server) =>
      server.handleUnary(InboxService.method.replyInbox, ({ question }) => {
        questions.push(question);
        return { status: InboxRequestStatus.SENT };
      }),
    );
    const key = { kind: "key", key: "1" } as const;
    await replyInboxRequest(connection, request, key, signal, () => true, "Run ls?");
    await replyInboxRequest(connection, request, key, signal);
    expect(questions).toEqual(["Run ls?", ""]);
  });

  for (const [label, { serve, run }] of Object.entries(actions)) {
    it(`cancels ${label} when the initiating connection changes while the channel opens`, async () => {
      let current = true;
      const handled = vi.fn();
      const connection = await serveEnvironment(
        (server) => serve(server, handled),
        () => {
          current = false;
        },
      );
      await expect(run(connection, () => current)).rejects.toBeInstanceOf(InboxConnectionChanged);
      expect(handled).not.toHaveBeenCalled();
    });

    it(`sends ${label} once when the Host rejects authorization after dispatch`, async () => {
      const handled = vi.fn(() => {
        throw new DaemonRpcError(StatusCode.UNAUTHENTICATED, "session_required", "Denied");
      });
      const connection = await serveEnvironment((server) => serve(server, handled));
      await expect(run(connection, () => true)).rejects.toBeInstanceOf(ProtoInboxUnauthorizedError);
      expect(handled).toHaveBeenCalledTimes(1);
    });
  }

  it("forwards pin, unpin, unread, and read marks with the entry identity", async () => {
    const sent: object[] = [];
    const connection = await serveEnvironment((server) =>
      server.handleUnary(InboxService.method.markInbox, (mark) => {
        sent.push(mark);
        return {};
      }),
    );
    for (const action of ["pin", "unpin", "read", "unread"] as const)
      await markInboxEntry(connection, entry, action, signal);
    expect(sent).toMatchObject(
      [
        InboxMarkAction.PIN,
        InboxMarkAction.UNPIN,
        InboxMarkAction.READ,
        InboxMarkAction.UNREAD,
      ].map((action) => ({
        action,
        entry: { reference: request.reference, createdAt: 1, turn: 1, since: 2 },
      })),
    );
  });
});

describe("subscribeInbox", () => {
  it("resumes from the last cursor with the Inbox it already holds", async () => {
    const cursors: unknown[] = [];
    const connection = await serveEnvironment((server) =>
      server.handleServerStream(InboxService.method.streamInbox, async function* (input) {
        cursors.push(input.enableResume && input.resumeCursor?.seq);
        const cursor = { id: "gen-1", seq: 4 };
        if (input.resumeCursor) yield { cursor, event: { case: "resumed", value: {} } };
        else yield { cursor, event: { case: "snapshot", value: { entries: [] } } };
      }),
    );
    const resume = new InboxResume();
    const inboxes = [];
    for (let attempt = 0; attempt < 2; attempt++)
      for await (const inbox of subscribeInbox(connection, signal, resume)) inboxes.push(inbox);
    expect(cursors).toEqual([undefined, 4]);
    expect(inboxes).toEqual([
      { entries: [], fallback: null },
      { entries: [], fallback: null },
    ]);
  });
});

describe("subscribeEnvironment", () => {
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

  it("reads the shared Environment topic and stamps its incarnation", async () => {
    const topic = vi.fn<EnvironmentConnection["topic"]>(async function* () {
      yield { cursor, value: snapshot, live: true };
    });
    const events = [];
    for await (const event of subscribeEnvironment(fakeEnvironmentConnection({ topic }), signal))
      events.push(event);
    expect(topic).toHaveBeenCalledExactlyOnceWith(environmentTopic, signal, undefined);
    expect(events).toEqual([{ ...snapshot, incarnation: cursor.generation }]);
  });

  it("preserves authoritative revocation from channel admission", async () => {
    const connection = fakeEnvironmentConnection({
      // oxlint-disable-next-line require-yield -- The channel refuses before any state.
      topic: async function* () {
        throw new AccessRefused("device_revoked");
      },
    });
    await expect(subscribeEnvironment(connection, signal).next()).rejects.toBeInstanceOf(
      AccessRefused,
    );
  });
});
