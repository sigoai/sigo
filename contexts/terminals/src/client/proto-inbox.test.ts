import {
  AgentState,
  createDaemonRpcServer,
  DaemonRpcError,
  InboxControlHolderKind,
  InboxGroup,
  InboxMarkAction,
  InboxQuickReplyInputKind,
  InboxRequestStatus,
  InboxService,
  OperationApprovalDecision,
  OperationApprovalState,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { readTopicFrames } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession, type Carrier } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import {
  acceptProtoEarlyInboxTopic,
  callProtoInboxChannelRoute,
  decideProtoOperationApproval,
  getProtoInbox,
  markProtoInbox,
  openProtoInboxDisplayChannelRead,
  openProtoInboxStream,
  previewProtoInbox,
  ProtoInboxControlDeniedError,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxOutcomeUnknownError,
  ProtoInboxRequestUnavailableError,
  ProtoInboxUnauthorizedError,
  replyProtoInbox,
  streamProtoInboxEvents,
  streamProtoInboxTopic,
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
      server.handleUnary(InboxService.method.replyInbox, () => {
        throw new DaemonRpcError(
          StatusCode.PERMISSION_DENIED,
          "control_denied",
          "View-only device",
        );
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

      const sampleRequest = {
        reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
        createdAt: 1,
        turn: 1,
        blockedAt: 2,
      };
      await expect(
        replyProtoInbox(
          session,
          sampleRequest,
          { kind: "key", key: "1" },
          AbortSignal.timeout(5_000),
        ),
      ).rejects.toBeInstanceOf(ProtoInboxControlDeniedError);
      expect(
        await callProtoInboxChannelRoute(
          session,
          "/api/inbox/reply",
          { request: sampleRequest, input: { kind: "key", key: "1" } },
          AbortSignal.timeout(5_000),
        ),
      ).toEqual({ status: 403, body: { error: "control_denied" } });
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

  it("supports quick reply preview/reply, stale attribution, display topic, and early topic push", async () => {
    const request = {
      reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
      createdAt: 1000,
      turn: 3,
      blockedAt: 2000,
    };
    let seenKeys: string[] | undefined;
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(InboxService.method.previewInbox, () => ({
        status: InboxRequestStatus.CURRENT,
        tail: ["? Continue?", "  1 Yes"],
        agent: { state: AgentState.BLOCKED, title: "Review PR", hasSince: true, since: 2000 },
      }));
      server.handleUnary(InboxService.method.replyInbox, (req) => {
        if (req.input?.kind === InboxQuickReplyInputKind.KEYS) {
          seenKeys = [...req.input.keys];
          return {
            status: InboxRequestStatus.SENT,
            agent: { state: AgentState.WORKING, title: "Review PR", hasSince: true, since: 2100 },
          };
        }
        if (req.input?.kind === InboxQuickReplyInputKind.KEY && req.input.value === "2") {
          throw new DaemonRpcError(StatusCode.DEADLINE_EXCEEDED, "outcome_unknown", "Timed out");
        }
        if (req.input?.kind === InboxQuickReplyInputKind.KEY && req.input.value === "3") {
          return {
            status: InboxRequestStatus.HANDLED,
            agent: { state: AgentState.IDLE, title: "Review PR", hasSince: true, since: 3000 },
            handler: {
              holder: {
                kind: InboxControlHolderKind.DEVICE,
                hasName: true,
                name: "Test Phone",
              },
              at: 2500,
              input: { kind: InboxQuickReplyInputKind.KEY, value: "1" },
            },
          };
        }
        return {
          status: InboxRequestStatus.SENT,
          agent: { state: AgentState.BLOCKED, title: "Review PR", hasSince: true, since: 2000 },
        };
      });
      server.handleServerStream(InboxService.method.streamInboxDisplay, async function* () {
        yield {
          cursor: { id: "11111111-1111-4111-8111-111111111111", seq: 1 },
          event: {
            case: "snapshot",
            value: {
              savedAt: 0,
              entries: [
                {
                  reference: sampleProtoEntry.reference,
                  hasCreatedAt: true,
                  createdAt: 1000,
                  group: InboxGroup.ATTENTION,
                  state: AgentState.BLOCKED,
                  title: "Review PR",
                  agent: "claude",
                  kind: "question",
                  cwd: "repo",
                  hasProgress: false,
                  progress: 0,
                  hasSince: true,
                  since: 2000,
                  turn: 3,
                  detached: false,
                  mark: { ...sampleProtoEntry.mark, pinned: false },
                },
              ],
            },
          },
        };
      });
      server.handleServerStream(InboxService.method.streamInbox, async function* () {
        yield {
          cursor: { id: "22222222-2222-4222-8222-222222222222", seq: 1 },
          event: {
            case: "snapshot",
            value: { entries: [sampleProtoEntry], hasFallback: false, fallback: [] },
          },
        };
      });
      const earlyPush = server.openServerStream(InboxService.method.streamInbox, {
        traceId: "early-subscribe",
        priority: "metadata",
      });
      void (async () => {
        await earlyPush.send({
          cursor: { id: "33333333-3333-4333-8333-333333333333", seq: 1 },
          event: {
            case: "snapshot",
            value: { entries: [sampleProtoEntry], hasFallback: false, fallback: [] },
          },
        });
        await earlyPush.close();
      })();
    });

    const session = await openLocalSession(endpoint.carrier, "initiator");
    try {
      // Early push on even stream ID 2 is accepted by acceptProtoEarlyInboxTopic.
      const earlyPublications: unknown[] = [];
      await new Promise<void>((resolve, reject) => {
        const off = session.onStream((stream) => {
          const accepted = acceptProtoEarlyInboxTopic(
            stream,
            undefined,
            AbortSignal.timeout(5_000),
          );
          if (!accepted) {
            reject(new Error("Expected early inbox stream to be accepted."));
            return;
          }
          off();
          void (async () => {
            for await (const pub of accepted) earlyPublications.push(pub);
            resolve();
          })().catch(reject);
        });
      });
      expect(earlyPublications.map((p) => (p as { kind: string }).kind)).toEqual([
        "snapshot",
        "caught-up",
      ]);

      // Preview & Reply RPCs + error mapping.
      const preview = await previewProtoInbox(session, request, AbortSignal.timeout(5_000));
      expect(preview).toEqual({
        status: "current",
        tail: ["? Continue?", "  1 Yes"],
        agent: { state: "blocked", title: "Review PR", since: 2000 },
      });

      const sent = await replyProtoInbox(
        session,
        request,
        { kind: "key", key: "1" },
        AbortSignal.timeout(5_000),
      );
      expect(sent).toEqual({
        status: "sent",
        agent: { state: "blocked", title: "Review PR", since: 2000 },
      });

      const stale = await replyProtoInbox(
        session,
        request,
        { kind: "key", key: "3" },
        AbortSignal.timeout(5_000),
      );
      expect(stale).toEqual({
        status: "handled",
        agent: { state: "idle", title: "Review PR", since: 3000 },
        handler: {
          holder: { kind: "device", name: "Test Phone" },
          at: 2500,
          input: { kind: "key", key: "1" },
        },
      });

      await expect(
        replyProtoInbox(session, request, { kind: "key", key: "2" }, AbortSignal.timeout(5_000)),
      ).rejects.toBeInstanceOf(ProtoInboxOutcomeUnknownError);

      const keysReply = await callProtoInboxChannelRoute(
        session,
        "/api/inbox/reply",
        { request, input: { kind: "keys", keys: ["1", "tab", "enter"] } },
        AbortSignal.timeout(5_000),
      );
      expect(keysReply).toEqual({
        status: 200,
        body: {
          status: "sent",
          agent: { state: "working", title: "Review PR", since: 2100 },
        },
      });
      expect(seenKeys).toEqual(["1", "tab", "enter"]);

      const unknownHttp = await callProtoInboxChannelRoute(
        session,
        "/api/inbox/reply",
        { request, input: { kind: "key", key: "2" } },
        AbortSignal.timeout(5_000),
      );
      expect(unknownHttp).toEqual({
        status: 504,
        body: { error: "outcome_unknown", outcomeUnknown: true },
      });

      // Display topic ChannelRead yields snapshot + caught-up NDJSON frames.
      const displayRead = await openProtoInboxDisplayChannelRead(
        session,
        { subscription: true },
        AbortSignal.timeout(5_000),
      );
      expect(displayRead.head.status).toBe(200);
      const displayFrames = [];
      for await (const frame of readTopicFrames(displayRead.body)) {
        displayFrames.push(frame);
      }
      expect(displayFrames.map((f) => f.kind)).toEqual(["snapshot", "caught-up"]);

      // Client-initiated Inbox topic stream yields snapshot + caught-up.
      const topicFrames = [];
      for await (const frame of streamProtoInboxTopic(
        session,
        undefined,
        AbortSignal.timeout(5_000),
      )) {
        topicFrames.push(frame);
      }
      expect(topicFrames.map((f) => f.kind)).toEqual(["snapshot", "caught-up"]);
    } finally {
      session.close();
      await endpoint.close();
    }
  });

  it("decodes Inbox approvals and dispatches DecideOperationApproval RPC and channel route", async () => {
    const requestId = "11111111-1111-4111-8111-111111111111";
    const missingId = "22222222-2222-4222-8222-222222222222";
    const sampleApproval = {
      id: requestId,
      origin: "Work Mac",
      agent: "claude-code",
      terminal: { environmentId: "env-1", coreId: "core-1", address: "t1" },
      action: "Allow new devices automatically",
      target: "Work Mac",
      createdAt: 1000,
      expiresAt: 121_000,
      state: OperationApprovalState.PENDING,
      decidedBy: "",
    };

    const seenDecisions: OperationApprovalDecision[] = [];
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(InboxService.method.getInbox, () => ({
        inbox: {
          entries: [],
          hasFallback: false,
          fallback: [],
          approvals: [sampleApproval],
        },
      }));
      server.handleUnary(InboxService.method.decideOperationApproval, (req) => {
        if (req.requestId !== requestId) {
          throw new DaemonRpcError(StatusCode.NOT_FOUND, "request_unavailable", "Missing");
        }
        seenDecisions.push(req.decision);
        return {
          approval: {
            ...sampleApproval,
            state:
              req.decision === OperationApprovalDecision.APPROVE
                ? OperationApprovalState.APPROVED
                : OperationApprovalState.DECLINED,
            decidedBy: "This computer",
          },
        };
      });
    });

    const session = await openLocalSession(endpoint.carrier, "initiator");
    try {
      const inbox = await getProtoInbox(session, AbortSignal.timeout(5_000));
      expect(inbox.approvals).toEqual([
        {
          id: requestId,
          origin: "Work Mac",
          agent: "claude-code",
          terminal: { environmentId: "env-1", coreId: "core-1", address: "t1" },
          action: "Allow new devices automatically",
          target: "Work Mac",
          createdAt: 1000,
          expiresAt: 121_000,
          state: "pending",
        },
      ]);

      const approved = await decideProtoOperationApproval(
        session,
        requestId,
        "approve",
        AbortSignal.timeout(5_000),
      );
      expect(approved).toMatchObject({
        id: requestId,
        state: "approved",
        decidedBy: "This computer",
      });

      const routeFlat = await callProtoInboxChannelRoute(
        session,
        "/api/inbox/approval",
        { requestId, decision: "decline" },
        AbortSignal.timeout(5_000),
      );
      expect(routeFlat).toMatchObject({
        status: 200,
        body: { id: requestId, state: "declined", decidedBy: "This computer" },
      });

      const routeNested = await callProtoInboxChannelRoute(
        session,
        "/api/inbox/approval",
        { approval: { requestId, decision: "approve" } },
        AbortSignal.timeout(5_000),
      );
      expect(routeNested).toMatchObject({
        status: 200,
        body: { id: requestId, state: "approved" },
      });

      await expect(
        decideProtoOperationApproval(session, missingId, "approve", AbortSignal.timeout(5_000)),
      ).rejects.toBeInstanceOf(ProtoInboxRequestUnavailableError);

      const routeMissing = await callProtoInboxChannelRoute(
        session,
        "/api/inbox/approval",
        { requestId: missingId, decision: "approve" },
        AbortSignal.timeout(5_000),
      );
      expect(routeMissing).toEqual({
        status: 404,
        body: { error: "request_unavailable" },
      });

      const routeInvalid = await callProtoInboxChannelRoute(
        session,
        "/api/inbox/approval",
        { requestId: "not-a-uuid", decision: "approve" },
        AbortSignal.timeout(5_000),
      );
      expect(routeInvalid).toEqual({
        status: 400,
        body: { error: "invalid_request" },
      });

      expect(seenDecisions).toEqual([
        OperationApprovalDecision.APPROVE,
        OperationApprovalDecision.DECLINE,
        OperationApprovalDecision.APPROVE,
      ]);
    } finally {
      session.close();
      await endpoint.close();
    }
  });

  it("decodes screen-parsed permission command and options on GetInbox and PreviewInbox (SIGO-1036)", async () => {
    const permission = {
      question: "Run this command?",
      command: "touch probe.txt",
      options: [
        { key: "1", text: "Yes, run command" },
        { key: "2", text: "No, cancel" },
      ],
      escape: "Cancel",
    };
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(InboxService.method.getInbox, () => ({
        inbox: {
          entries: [
            {
              ...sampleProtoEntry,
              agent: "antigravity",
              kind: "permission",
              message: "Run this command?",
              permission,
            },
          ],
          hasFallback: false,
          fallback: [],
          approvals: [],
        },
      }));
      server.handleUnary(InboxService.method.previewInbox, () => ({
        status: InboxRequestStatus.CURRENT,
        tail: ["Requesting permission for:", "  touch probe.txt"],
        agent: {
          state: AgentState.BLOCKED,
          title: "Antigravity",
          hasSince: true,
          since: 2000,
        },
        permission,
      }));
    });

    const session = await openLocalSession(endpoint.carrier, "initiator");
    try {
      const inbox = await getProtoInbox(session, AbortSignal.timeout(5_000));
      expect(inbox.entries[0]?.permission).toEqual(permission);

      const preview = await previewProtoInbox(
        session,
        {
          reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
          createdAt: 1000,
          turn: 3,
          blockedAt: 2000,
        },
        AbortSignal.timeout(5_000),
      );
      expect(preview).toMatchObject({
        status: "current",
        permission,
      });
    } finally {
      session.close();
      await endpoint.close();
    }
  });
});
