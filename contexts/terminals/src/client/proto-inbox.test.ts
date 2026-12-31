import {
  AgentState,
  createDaemonRpcClient,
  createDaemonRpcServer,
  DaemonRpcError,
  decodeProto,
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
import type { TopicPublication } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession, type Carrier } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import type { TerminalInbox } from "../inbox.ts";
import {
  decideProtoOperationApproval,
  getProtoInbox,
  inboxChannelTopic,
  markProtoInbox,
  previewProtoInbox,
  ProtoInboxControlDeniedError,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxOutcomeUnknownError,
  ProtoInboxRequestUnavailableError,
  ProtoInboxUnauthorizedError,
  replyProtoInbox,
  streamProtoInboxDisplay,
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
  reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
  hasCreatedAt: true,
  createdAt: 1000,
  group: InboxGroup.NEEDS_YOU,
  state: AgentState.NEEDS_YOU,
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
    reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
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
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const inbox = await getProtoInbox(rpc, AbortSignal.timeout(5_000));
      expect(inbox.fallback).toBeNull();
      expect(inbox.entries).toHaveLength(1);
      expect(inbox.entries[0]).toMatchObject({
        title: "Review PR",
        group: "attention",
        state: "needs_you",
        agent: "claude",
        message: "Ship now?",
        turn: 3,
        mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false, pinned: true },
      });

      const [entry] = inbox.entries;
      if (!entry) throw new Error("Expected an Inbox entry.");
      const marked = await markProtoInbox(rpc, entry, "snooze", AbortSignal.timeout(5_000));
      expect(marked).toEqual({ marked: true });
      expect(seenAction).toBe(InboxMarkAction.SNOOZE);

      await expect(
        markProtoInbox(
          rpc,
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

  it("resumes StreamInbox and maps core_unavailable / unauthorized", async () => {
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
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const events = [];
      for await (const ev of streamProtoInboxEvents(rpc, AbortSignal.timeout(5_000), {
        resumeCursor: { id: "gen-1", seq: 1 },
      })) {
        events.push(ev);
      }
      expect(events).toEqual([{ kind: "resumed", cursor: { id: "gen-1", seq: 1 } }]);

      await expect(async () => {
        for await (const _ev of streamProtoInboxEvents(rpc, AbortSignal.timeout(5_000))) {
          // Expect error before first item.
        }
      }).rejects.toBeInstanceOf(ProtoInboxCoreUnavailableError);

      await expect(getProtoInbox(rpc, AbortSignal.timeout(5_000))).rejects.toBeInstanceOf(
        ProtoInboxUnauthorizedError,
      );

      const sampleRequest = {
        reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
        createdAt: 1,
        turn: 1,
        blockedAt: 2,
      };
      await expect(
        replyProtoInbox(rpc, sampleRequest, { kind: "key", key: "1" }, AbortSignal.timeout(5_000)),
      ).rejects.toBeInstanceOf(ProtoInboxControlDeniedError);
    } finally {
      session.close();
      await endpoint.close();
    }
  });

  it("carries the Bot that looks after a Lent terminal, and nothing for the others", async () => {
    const loan = {
      assignee: { target: { case: "bot" as const, value: { id: "bot", name: "Iris" } } },
      avatarSeed: 7,
      avatarTone: 9,
      answering: true,
    };
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(InboxService.method.getInbox, () => ({
        inbox: { entries: [{ ...sampleProtoEntry, loan }, sampleProtoEntry] },
      }));
    });
    const session = await openLocalSession(endpoint.carrier, "initiator");
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const inbox = await getProtoInbox(rpc, AbortSignal.timeout(5_000));
      // A tone that this client does not have still shows the row.
      expect(inbox.entries[0]?.loan).toEqual({
        botId: "bot",
        botName: "Iris",
        avatar: { seed: 7, tone: 5 },
        answering: true,
      });
      expect(inbox.entries[1]).not.toHaveProperty("loan");
    } finally {
      session.close();
      await endpoint.close();
    }
  });

  it("omits mark.pinned when false and sends pin, unpin, unread, and read marks", async () => {
    const actions: InboxMarkAction[] = [];
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(InboxService.method.getInbox, () => ({
        inbox: {
          entries: [
            sampleProtoEntry,
            {
              ...sampleProtoEntry,
              reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t2" },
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
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const inbox = await getProtoInbox(rpc, AbortSignal.timeout(5_000));
      expect(inbox.entries[0]?.mark.pinned).toBe(true);
      expect(inbox.entries[1]?.mark.pinned).toBeUndefined();
      expect("pinned" in (inbox.entries[1]?.mark ?? {})).toBe(false);

      const [entry] = inbox.entries;
      if (!entry) throw new Error("Expected an Inbox entry.");
      for (const action of ["pin", "unpin", "read", "unread"] as const) {
        await markProtoInbox(rpc, entry, action);
      }
      expect(actions).toEqual([
        InboxMarkAction.PIN,
        InboxMarkAction.UNPIN,
        InboxMarkAction.READ,
        InboxMarkAction.UNREAD,
      ]);
    } finally {
      session.close();
      await endpoint.close();
    }
  });

  it("supports quick reply preview/reply, stale attribution, display topic, and early topic push", async () => {
    const request = {
      reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      createdAt: 1000,
      turn: 3,
      blockedAt: 2000,
    };
    let seenKeys: string[] | undefined;
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(InboxService.method.previewInbox, () => ({
        status: InboxRequestStatus.CURRENT,
        tail: ["? Continue?", "  1 Yes"],
        agent: { state: AgentState.NEEDS_YOU, title: "Review PR", hasSince: true, since: 2000 },
      }));
      server.handleUnary(InboxService.method.replyInbox, (req) => {
        if (req.input?.kind === InboxQuickReplyInputKind.KEYS) {
          seenKeys = [...req.input.keys];
          return {
            status: InboxRequestStatus.SENT,
            agent: {
              state: AgentState.IN_PROGRESS,
              title: "Review PR",
              hasSince: true,
              since: 2100,
            },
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
          agent: { state: AgentState.NEEDS_YOU, title: "Review PR", hasSince: true, since: 2000 },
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
                  group: InboxGroup.NEEDS_YOU,
                  state: AgentState.NEEDS_YOU,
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
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      // The Host daemon pushes the early Inbox on an even stream ID.
      const early = await new Promise<AsyncIterable<TopicPublication<TerminalInbox>>>(
        (resolve, reject) => {
          const off = session.onStream((stream) => {
            off();
            const signal = AbortSignal.timeout(5_000);
            const accepted = inboxChannelTopic.early?.accept(stream, undefined, signal);
            if (accepted) resolve(accepted);
            else reject(new Error("Expected early Inbox stream to be accepted."));
          });
        },
      );
      const earlyKinds = [];
      for await (const frame of early) earlyKinds.push(frame.kind);
      expect(earlyKinds).toEqual(["snapshot", "caught-up"]);

      // Preview & Reply RPCs + error mapping.
      const preview = await previewProtoInbox(rpc, request, AbortSignal.timeout(5_000));
      expect(preview).toEqual({
        status: "current",
        tail: ["? Continue?", "  1 Yes"],
        agent: { state: "needs_you", title: "Review PR", since: 2000 },
      });

      const sent = await replyProtoInbox(
        rpc,
        request,
        { kind: "key", key: "1" },
        AbortSignal.timeout(5_000),
      );
      expect(sent).toEqual({
        status: "sent",
        agent: { state: "needs_you", title: "Review PR", since: 2000 },
      });

      const stale = await replyProtoInbox(
        rpc,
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
        replyProtoInbox(rpc, request, { kind: "key", key: "2" }, AbortSignal.timeout(5_000)),
      ).rejects.toBeInstanceOf(ProtoInboxOutcomeUnknownError);

      await expect(
        replyProtoInbox(rpc, request, { kind: "keys", keys: ["1", "tab", "enter"] }),
      ).resolves.toEqual({
        status: "sent",
        agent: { state: "in_progress", title: "Review PR", since: 2100 },
      });
      expect(seenKeys).toEqual(["1", "tab", "enter"]);

      const display = [];
      for await (const event of streamProtoInboxDisplay(rpc, undefined, AbortSignal.timeout(5_000)))
        display.push(event);
      expect(display).toMatchObject([
        {
          kind: "snapshot",
          cursor: { generation: "11111111-1111-4111-8111-111111111111", seq: 1 },
          value: { entries: [{ title: "Review PR", group: "attention" }] },
        },
      ]);

      // Client-initiated Inbox topic stream yields snapshot + caught-up.
      const topicKinds = [];
      for await (const frame of inboxChannelTopic.open(
        session,
        undefined,
        AbortSignal.timeout(5_000),
      ))
        topicKinds.push(frame.kind);
      expect(topicKinds).toEqual(["snapshot", "caught-up"]);
    } finally {
      session.close();
      await endpoint.close();
    }
  });

  it("encodes Flight 1 earlyData as InboxService/StreamInbox with Protobuf StreamInboxRequest", () => {
    const fresh = inboxChannelTopic.early?.intent(undefined);
    expect(fresh?.operation).toBe("/sigo.terminals.v1.InboxService/StreamInbox");
    const decodedFresh = decodeProto(InboxService.method.streamInbox.input, fresh!.payload);
    expect(decodedFresh.enableResume).toBe(true);
    expect(decodedFresh.resumeCursor).toBeUndefined();

    const resumed = inboxChannelTopic.early?.intent({
      generation: "11111111-1111-4111-8111-111111111111",
      seq: 7,
    });
    expect(resumed?.operation).toBe("/sigo.terminals.v1.InboxService/StreamInbox");
    const decodedResumed = decodeProto(InboxService.method.streamInbox.input, resumed!.payload);
    expect(decodedResumed.enableResume).toBe(true);
    expect(decodedResumed.resumeCursor).toMatchObject({
      id: "11111111-1111-4111-8111-111111111111",
      seq: 7,
    });
  });

  it("decodes Inbox approvals and sends DecideOperationApproval", async () => {
    const requestId = "11111111-1111-4111-8111-111111111111";
    const missingId = "22222222-2222-4222-8222-222222222222";
    const sampleApproval = {
      id: requestId,
      origin: "Work Mac",
      agent: "claude-code",
      terminal: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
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
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const inbox = await getProtoInbox(rpc, AbortSignal.timeout(5_000));
      expect(inbox.approvals).toEqual([
        {
          id: requestId,
          origin: "Work Mac",
          agent: "claude-code",
          terminal: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
          action: "Allow new devices automatically",
          target: "Work Mac",
          createdAt: 1000,
          expiresAt: 121_000,
          state: "pending",
        },
      ]);

      const approved = await decideProtoOperationApproval(
        rpc,
        requestId,
        "approve",
        AbortSignal.timeout(5_000),
      );
      expect(approved).toMatchObject({
        id: requestId,
        state: "approved",
        decidedBy: "This computer",
      });

      await expect(decideProtoOperationApproval(rpc, requestId, "decline")).resolves.toMatchObject({
        id: requestId,
        state: "declined",
      });
      await expect(
        decideProtoOperationApproval(rpc, missingId, "approve", AbortSignal.timeout(5_000)),
      ).rejects.toBeInstanceOf(ProtoInboxRequestUnavailableError);

      expect(seenDecisions).toEqual([
        OperationApprovalDecision.APPROVE,
        OperationApprovalDecision.DECLINE,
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
              title: "⚑ 1 needs you · Antigravity CLI · Run probe command",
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
          state: AgentState.NEEDS_YOU,
          title: "Antigravity CLI · Run probe command",
          hasSince: true,
          since: 2000,
        },
        permission,
      }));
    });

    const session = await openLocalSession(endpoint.carrier, "initiator");
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const inbox = await getProtoInbox(rpc, AbortSignal.timeout(5_000));
      expect(inbox.entries[0]?.permission).toEqual(permission);
      expect(inbox.entries[0]?.title).toBe("Run probe command");

      const preview = await previewProtoInbox(
        rpc,
        {
          reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
          createdAt: 1000,
          turn: 3,
          blockedAt: 2000,
        },
        AbortSignal.timeout(5_000),
      );
      expect(preview).toMatchObject({
        status: "current",
        agent: { title: "Run probe command" },
        permission,
      });
    } finally {
      session.close();
      await endpoint.close();
    }
  });
});
