import {
  AgentState,
  createDaemonRpcServer,
  DaemonRpcError,
  InboxGroup,
  InboxMarkAction,
  InboxService,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession, type Carrier } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import {
  callProtoInboxChannelRoute,
  getProtoInbox,
  markProtoInbox,
  openProtoInboxStream,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxUnauthorizedError,
  streamProtoInboxEvents,
} from "./proto-inbox.ts";

function createTestProtoEndpoint(setup: (server: DaemonRpcServer) => void): {
  carrier: Carrier;
  close(): Promise<void>;
} {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const serverReady = openLocalSession(serverCarrier, "responder").then((session) => {
    const server = createDaemonRpcServer(session);
    setup(server);
    return session;
  });
  return {
    carrier: clientCarrier,
    async close() {
      const session = await serverReady;
      session.close();
    },
  };
}

const sampleProtoEntry = {
  reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
  hasCreatedAt: true,
  createdAt: 1000,
  group: InboxGroup.ATTENTION,
  state: AgentState.BLOCKED,
  title: "Review PR",
  agent: "claude",
  kind: "question",
  hasMessage: true,
  message: "Ship now?",
  hasProgress: false,
  progress: 0,
  hasSince: true,
  since: 2000,
  turn: 3,
  detached: false,
  cwd: "/repo",
  request: {
    reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
    createdAt: 1000,
    turn: 3,
    blockedAt: 2000,
  },
  mark: {
    read: false,
    hasSnoozedUntil: false,
    snoozedUntil: 0,
    hasRemindedAt: false,
    remindedAt: 0,
    muted: false,
    pinned: true,
  },
};

describe("proto-inbox client", () => {
  it("fetches Inbox snapshot and maps mark RPC requests and errors", async () => {
    let seenAction: InboxMarkAction | undefined;
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(InboxService.method.getInbox, () => ({
        inbox: {
          entries: [sampleProtoEntry],
          hasFallback: false,
          fallback: [],
        },
      }));
      server.handleUnary(InboxService.method.markInbox, (req) => {
        seenAction = req.action;
        if (req.entry?.reference?.environmentId === "wrong-env") {
          throw new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "invalid_request", "Wrong env");
        }
        return { marked: true };
      });
    });

    const session = await openLocalSession(endpoint.carrier, "initiator");
    try {
      const inbox = await getProtoInbox(session, AbortSignal.timeout(5_000));
      expect(inbox.fallback).toBeNull();
      expect(inbox.entries).toHaveLength(1);
      expect(inbox.entries[0]).toMatchObject({
        title: "Review PR",
        group: "attention",
        state: "blocked",
        agent: "claude",
        message: "Ship now?",
        turn: 3,
        mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false, pinned: true },
      });

      const [entry] = inbox.entries;
      if (!entry) throw new Error("Expected an Inbox entry.");
      const marked = await markProtoInbox(session, entry, "snooze", AbortSignal.timeout(5_000));
      expect(marked).toEqual({ marked: true });
      expect(seenAction).toBe(InboxMarkAction.SNOOZE);

      await expect(
        markProtoInbox(
          session,
          { ...entry, reference: { ...entry.reference, environmentId: "wrong-env" } },
          "read",
          AbortSignal.timeout(5_000),
        ),
      ).rejects.toBeInstanceOf(ProtoInboxInvalidRequestError);
    } finally {
      session.close();
      await endpoint.close();
    }
  });

  it("receives server-initiated early-subscribe push stream on even stream ID", async () => {
    const endpoint = createTestProtoEndpoint((server) => {
      const push = server.openServerStream(InboxService.method.streamInbox, {
        traceId: "early-subscribe",
        priority: "metadata",
      });
      void (async () => {
        await push.send({
          cursor: { id: "gen-1", seq: 1 },
          event: {
            case: "snapshot",
            value: { entries: [sampleProtoEntry], hasFallback: false, fallback: [] },
          },
        });
        await push.send({
          cursor: { id: "gen-1", seq: 2 },
          event: {
            case: "entry",
            value: {
              ...sampleProtoEntry,
              mark: { ...sampleProtoEntry.mark, read: true },
            },
          },
        });
        await push.close();
      })();
    });

    const snapshots = [];
    for await (const snapshot of openProtoInboxStream(
      () => endpoint.carrier,
      AbortSignal.timeout(5_000),
      { early: true },
    )) {
      snapshots.push(snapshot);
    }
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]?.entries[0]?.mark.read).toBe(false);
    expect(snapshots[1]?.entries[0]?.mark.read).toBe(true);
    await endpoint.close();
  });

  it("falls back to client-initiated StreamInbox and maps core_unavailable / unauthorized", async () => {
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleServerStream(InboxService.method.streamInbox, async function* (req) {
        if (req.resumeCursor?.id === "gen-1" && req.resumeCursor.seq === 1) {
          yield {
            cursor: { id: "gen-1", seq: 1 },
            event: { case: "resumed", value: {} },
          };
          return;
        }
        throw new DaemonRpcError(StatusCode.UNAVAILABLE, "core_unavailable", "No core");
      });
      server.handleUnary(InboxService.method.getInbox, () => {
        throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, "permission_denied", "Denied");
      });
    });

    const session = await openLocalSession(endpoint.carrier, "initiator");
    try {
      const events = [];
      for await (const ev of streamProtoInboxEvents(session, AbortSignal.timeout(5_000), {
        resumeCursor: { id: "gen-1", seq: 1 },
      })) {
        events.push(ev);
      }
      expect(events).toEqual([{ kind: "resumed", cursor: { id: "gen-1", seq: 1 } }]);

      await expect(async () => {
        for await (const _ev of streamProtoInboxEvents(session, AbortSignal.timeout(5_000), {
          early: false,
        })) {
          // Expect error before first item.
        }
      }).rejects.toBeInstanceOf(ProtoInboxCoreUnavailableError);

      await expect(getProtoInbox(session, AbortSignal.timeout(5_000))).rejects.toBeInstanceOf(
        ProtoInboxUnauthorizedError,
      );
    } finally {
      session.close();
      await endpoint.close();
    }
  });

  it("omits mark.pinned when false and dispatches pin/unpin/unread/read over channel route", async () => {
    const actions: InboxMarkAction[] = [];
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(InboxService.method.getInbox, () => ({
        inbox: {
          entries: [
            sampleProtoEntry,
            {
              ...sampleProtoEntry,
              reference: { environmentId: "env-1", coreId: "core-1", address: "t2" },
              mark: { ...sampleProtoEntry.mark, pinned: false },
            },
          ],
          hasFallback: false,
          fallback: [],
        },
      }));
      server.handleUnary(InboxService.method.markInbox, (req) => {
        actions.push(req.action);
        return { marked: true };
      });
    });

    const session = await openLocalSession(endpoint.carrier, "initiator");
    try {
      const snapshotReply = await callProtoInboxChannelRoute(
        session,
        "/api/inbox",
        {},
        AbortSignal.timeout(5_000),
      );
      expect(snapshotReply?.status).toBe(200);
      const inbox = await getProtoInbox(session, AbortSignal.timeout(5_000));
      expect(inbox.entries[0]?.mark.pinned).toBe(true);
      expect(inbox.entries[1]?.mark.pinned).toBeUndefined();
      expect("pinned" in (inbox.entries[1]?.mark ?? {})).toBe(false);

      const [entry] = inbox.entries;
      if (!entry) throw new Error("Expected an Inbox entry.");
      for (const action of ["pin", "unpin", "read", "unread"] as const) {
        const reply = await callProtoInboxChannelRoute(
          session,
          "/api/inbox/mark",
          { mark: { action, entry } },
          AbortSignal.timeout(5_000),
        );
        expect(reply).toEqual({ status: 200, body: { marked: true } });
      }
      expect(actions).toEqual([
        InboxMarkAction.PIN,
        InboxMarkAction.UNPIN,
        InboxMarkAction.READ,
        InboxMarkAction.UNREAD,
      ]);

      const invalid = await callProtoInboxChannelRoute(
        session,
        "/api/inbox/mark",
        { mark: { action: "invalid", entry } },
        AbortSignal.timeout(5_000),
      );
      expect(invalid).toEqual({ status: 400, body: { error: "invalid_request" } });
      expect(await callProtoInboxChannelRoute(session, "/api/unknown", {})).toBeUndefined();
    } finally {
      session.close();
      await endpoint.close();
    }
  });
});
