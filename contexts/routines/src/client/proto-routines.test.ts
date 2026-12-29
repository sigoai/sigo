import {
  createDaemonRpcServer,
  createDaemonRpcSession,
  DaemonRpcError,
  DOMAIN_CODES,
  RoutinesService,
  StatusCode,
  type DaemonRpcClient,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import {
  checkConditions,
  claimProposalWebhookUrl,
  createRoutine,
  deleteRoutine,
  getRoutine,
  ingestSealedWebhook,
  listRoutines,
  runRoutineNow,
  setBotRoutineMute,
  toggleRoutine,
  updateRoutine,
} from "./proto-routines.ts";

async function connectRpc(): Promise<{
  readonly rpc: DaemonRpcClient;
  readonly server: DaemonRpcServer;
  close(): void;
}> {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [clientSession, serverSession] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  const server = createDaemonRpcServer(serverSession);
  const session = createDaemonRpcSession({
    open: (options) => clientSession.openStream(options),
    isGateError: () => false,
  });
  return {
    rpc: session.rpc,
    server,
    close() {
      server.dispose();
      clientSession.close();
      serverSession.close();
    },
  };
}

const SAMPLE_ROUTINE_PROTO = {
  id: "rtn_0123456789ab",
  environmentId: "01234567-89ab-4cde-8012-3456789abcde",
  botId: "bot_abcdef012345",
  name: "Nightly Audit",
  instructions: "Check open issues.",
  trigger: {
    trigger: {
      case: "schedule" as const,
      value: {
        scheduleKind: "interval",
        hasIntervalMs: true,
        intervalMs: 60_000,
        cron: "",
        timezone: "",
      },
    },
  },
  enabled: true,
  cooldownMs: 300_000,
  hasLastNotifiedAt: false,
  lastNotifiedAt: 0,
  hasLastFiredAt: false,
  lastFiredAt: 0,
  hasNextRunAt: true,
  nextRunAt: 1_700_000_060_000,
  version: 1,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

describe("proto-routines client", () => {
  it("round-trips every Routine RPC over the gated session", async () => {
    const { rpc, server, close } = await connectRpc();

    server.handleUnary(RoutinesService.method.listRoutines, () => ({
      routines: [SAMPLE_ROUTINE_PROTO],
      notificationsMuted: true,
      hasNextScheduledWakeAt: true,
      nextScheduledWakeAt: 1_700_000_060_000,
    }));
    server.handleUnary(RoutinesService.method.getRoutine, () => ({
      replayableWebhookAt: 1_700_000_000_000,
      routine: SAMPLE_ROUTINE_PROTO,
      hits: [
        {
          id: "rout_112233445566",
          routineId: SAMPLE_ROUTINE_PROTO.id,
          botId: SAMPLE_ROUTINE_PROTO.botId,
          conversationId: "conv_routine",
          scheduledFor: 1_700_000_010_000,
          manual: true,
          finishedAt: 1_700_000_011_000,
          turnId: "turn_aabbccddeeff",
          triggerKind: "schedule",
          triggerSummary: "Manual trigger",
          state: { case: "reported", value: "All green" },
          tainted: false,
          pushSuppressedReason: "",
          createdAt: 1_700_000_010_000,
        },
      ],
    }));
    server.handleUnary(RoutinesService.method.createRoutine, () => ({
      routine: SAMPLE_ROUTINE_PROTO,
      oneTimeWebhookUrl: "https://hooks.sigo.sh/wh/wh_testtoken1234567890",
    }));
    server.handleUnary(RoutinesService.method.updateRoutine, () => ({
      routine: { ...SAMPLE_ROUTINE_PROTO, version: 2, name: "Updated" },
      oneTimeWebhookUrl: "",
    }));
    server.handleUnary(RoutinesService.method.toggleRoutine, (req) => ({
      routine: { ...SAMPLE_ROUTINE_PROTO, enabled: req.enabled, version: 3 },
    }));
    server.handleUnary(RoutinesService.method.deleteRoutine, (req) => ({
      deleted: true,
      routineId: req.routineId,
    }));
    server.handleUnary(RoutinesService.method.runRoutineNow, () => ({
      executed: true,
      queued: false,
      turnId: "turn_1234567890ab",
      reason: "",
    }));
    server.handleUnary(RoutinesService.method.checkConditions, () => ({
      checked: [
        {
          routineId: SAMPLE_ROUTINE_PROTO.id,
          state: "armed",
          fired: false,
          rearmed: false,
          hasValue: true,
          value: 0,
          hasFingerprint: true,
          fingerprint: "0",
          error: "",
        },
      ],
    }));
    server.handleUnary(RoutinesService.method.ingestSealedWebhook, () => ({
      outcome: "processed",
      ack: true,
      routineId: SAMPLE_ROUTINE_PROTO.id,
      turnId: "turn_wh123456",
      hasCoalescedCount: false,
      coalescedCount: 0,
    }));
    server.handleUnary(RoutinesService.method.setBotRoutineMute, (req) => ({
      botId: req.botId,
      notificationsMuted: req.muted,
    }));
    server.handleUnary(RoutinesService.method.claimProposalWebhookUrl, () => ({
      hasOneTimeWebhookUrl: false,
      oneTimeWebhookUrl: "",
      hasRoutineId: false,
      routineId: "",
    }));

    try {
      const listed = await listRoutines(rpc, {
        botId: SAMPLE_ROUTINE_PROTO.botId,
      });
      expect(listed).toMatchObject({
        notificationsMuted: true,
        nextScheduledWakeAt: 1_700_000_060_000,
      });

      const detail = await getRoutine(rpc, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
      });
      expect(detail).toHaveProperty("replayableWebhookAt", 1_700_000_000_000);
      expect(detail).toMatchObject({
        hits: [{ id: "rout_112233445566", state: { kind: "reported", report: "All green" } }],
      });

      const created = await createRoutine(rpc, {
        botId: SAMPLE_ROUTINE_PROTO.botId,
        name: "Nightly Audit",
        instructions: "Check open issues.",
        trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      });
      expect(created).toMatchObject({
        oneTimeWebhookUrl: "https://hooks.sigo.sh/wh/wh_testtoken1234567890",
      });

      const updated = await updateRoutine(rpc, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
        expectedVersion: 1,
        name: "Updated",
      });
      expect(updated).toMatchObject({ routine: { version: 2, name: "Updated" } });

      const toggled = await toggleRoutine(rpc, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
        enabled: false,
      });
      expect(toggled).toMatchObject({ routine: { enabled: false } });

      const deleted = await deleteRoutine(rpc, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
      });
      expect(deleted).toEqual({ deleted: true, routineId: SAMPLE_ROUTINE_PROTO.id });

      const ran = await runRoutineNow(rpc, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
      });
      expect(ran).toMatchObject({ executed: true, queued: false });

      const checked = await checkConditions(rpc, {
        force: true,
      });
      expect(checked).toMatchObject({ checked: [{ state: "armed", value: 0 }] });

      const ingested = await ingestSealedWebhook(rpc, {
        delivery: {
          deliveryId: "11111111-2222-4333-8444-555555555555",
          routeId: "66666666-7777-4888-8999-aaaaaaaaaaaa",
          botId: SAMPLE_ROUTINE_PROTO.botId,
          receivedAt: 1_700_000_000_000,
          box: {
            version: 1,
            epk: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            ciphertext: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
          },
        },
      });
      expect(ingested).toMatchObject({ outcome: "processed", ack: true });

      const muted = await setBotRoutineMute(rpc, {
        botId: SAMPLE_ROUTINE_PROTO.botId,
        muted: false,
      });
      expect(muted).toEqual({ botId: SAMPLE_ROUTINE_PROTO.botId, notificationsMuted: false });

      const claimed = await claimProposalWebhookUrl(rpc, {
        cardId: "card_1",
      });
      expect(claimed).toEqual({ oneTimeWebhookUrl: null, routineId: null });
    } finally {
      close();
    }
  });

  it("reads a routine that Sigo turned off because its condition has no source left", async () => {
    const { rpc, server, close } = await connectRpc();
    const condition = (source?: { sourceKind: string; repoPath: string; metric: string }) => ({
      ...SAMPLE_ROUTINE_PROTO,
      trigger: {
        trigger: {
          case: "condition" as const,
          value: { ...(source && { source }), operator: "changed", pollIntervalMs: 60_000 },
        },
      },
    });
    server.handleUnary(RoutinesService.method.listRoutines, () => ({
      routines: [
        { ...condition(), enabled: false, hasDisabledReason: true, disabledReason: "Edit it." },
        // A Host daemon of the previous version still sends the source that was removed.
        condition({ sourceKind: "connector", repoPath: "", metric: "count" }),
        condition({ sourceKind: "repository", repoPath: "/repo", metric: "open_prs" }),
      ],
    }));

    try {
      const { routines } = await listRoutines(rpc, { botId: SAMPLE_ROUTINE_PROTO.botId });
      expect(routines.map(({ trigger, disabledReason }) => ({ trigger, disabledReason }))).toEqual([
        { trigger: null, disabledReason: "Edit it." },
        { trigger: null, disabledReason: null },
        {
          trigger: {
            kind: "condition",
            source: { sourceKind: "repository", repoPath: "/repo", metric: "open_prs" },
            operator: "changed",
            pollIntervalMs: 60_000,
          },
          disabledReason: null,
        },
      ]);
    } finally {
      close();
    }
  });

  it("preserves RPC domain errors", async () => {
    const { rpc, server, close } = await connectRpc();

    server.handleUnary(RoutinesService.method.getRoutine, () => {
      throw new DaemonRpcError(
        StatusCode.NOT_FOUND,
        DOMAIN_CODES.ROUTINE_NOT_FOUND,
        "Routine not found.",
      );
    });
    server.handleUnary(RoutinesService.method.updateRoutine, () => {
      throw new DaemonRpcError(
        StatusCode.FAILED_PRECONDITION,
        DOMAIN_CODES.VERSION_CONFLICT,
        "Version conflict.",
      );
    });

    try {
      await expect(getRoutine(rpc, { routineId: "rtn_missing12345" })).rejects.toMatchObject({
        domainCode: DOMAIN_CODES.ROUTINE_NOT_FOUND,
      });
      await expect(
        updateRoutine(rpc, {
          routineId: "rtn_missing12345",
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ domainCode: DOMAIN_CODES.VERSION_CONFLICT });
    } finally {
      close();
    }
  });
});
