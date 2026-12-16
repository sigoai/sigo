import {
  createDaemonRpcClient,
  createDaemonRpcServer,
  DaemonRpcError,
  RoutinesService,
  ROUTINE_NOT_FOUND_DOMAIN_CODE,
  StatusCode,
  VERSION_CONFLICT_DOMAIN_CODE,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import type { RoutineApiTransport } from "../client.ts";
import { ROUTINE_API_PATHS } from "../contract.ts";
import {
  callProtoRoutineRoute,
  createProtoRoutineTransport,
  ProtoRoutineRpcError,
} from "./proto-routines.ts";

function createInMemoryCarrierPair(): [Carrier, Carrier] {
  const listenersA = new Set<(frame: Uint8Array) => void>();
  const listenersB = new Set<(frame: Uint8Array) => void>();
  const closeA = new Set<(error?: Error) => void>();
  const closeB = new Set<(error?: Error) => void>();
  let closed = false;

  const make = (
    ownListeners: Set<(frame: Uint8Array) => void>,
    peerListeners: Set<(frame: Uint8Array) => void>,
    ownClose: Set<(error?: Error) => void>,
    peerClose: Set<(error?: Error) => void>,
  ): Carrier => ({
    maxFrameSize: 65_536,
    async open() {},
    async writable() {},
    async send(frame) {
      if (closed) throw new Error("closed");
      const copy = new Uint8Array(frame);
      queueMicrotask(() => {
        for (const fn of peerListeners) fn(copy);
      });
    },
    close() {
      if (closed) return;
      closed = true;
      for (const fn of ownClose) fn();
      for (const fn of peerClose) fn();
    },
    onMessage(fn) {
      ownListeners.add(fn);
      return () => ownListeners.delete(fn);
    },
    onClose(fn) {
      ownClose.add(fn);
      return () => ownClose.delete(fn);
    },
  });

  return [
    make(listenersA, listenersB, closeA, closeB),
    make(listenersB, listenersA, closeB, closeA),
  ];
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
  modelSlot: "routineCheap",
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
  it("round-trips all 11 Routine RPC routes over DaemonRpcClient", async () => {
    const [clientCarrier, serverCarrier] = createInMemoryCarrierPair();
    const serverSession = await openLocalSession(serverCarrier, "responder");
    const server = createDaemonRpcServer(serverSession);

    server.handleUnary(RoutinesService.method.listRoutines, () => ({
      routines: [SAMPLE_ROUTINE_PROTO],
      notificationsMuted: true,
      hasNextScheduledWakeAt: true,
      nextScheduledWakeAt: 1_700_000_060_000,
    }));
    server.handleUnary(RoutinesService.method.getRoutine, () => ({
      routine: SAMPLE_ROUTINE_PROTO,
      outputs: [
        {
          id: "rout_112233445566",
          routineId: SAMPLE_ROUTINE_PROTO.id,
          botId: SAMPLE_ROUTINE_PROTO.botId,
          hasTurnId: true,
          turnId: "turn_aabbccddeeff",
          triggerKind: "schedule",
          triggerSummary: "Manual trigger",
          outputText: "All green",
          modelSlot: "routineCheap",
          tainted: false,
          hasPushSuppressedReason: false,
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

    const clientSession = await openLocalSession(clientCarrier, "initiator");
    const rpc = createDaemonRpcClient(clientSession, { acceptServerStreams: false });

    try {
      const listed = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.list, {
        botId: SAMPLE_ROUTINE_PROTO.botId,
      });
      expect(listed).toMatchObject({
        notificationsMuted: true,
        nextScheduledWakeAt: 1_700_000_060_000,
      });

      const detail = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.get, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
      });
      expect(detail).toMatchObject({ outputs: [{ id: "rout_112233445566" }] });

      const created = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.create, {
        botId: SAMPLE_ROUTINE_PROTO.botId,
        name: "Nightly Audit",
        instructions: "Check open issues.",
        trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      });
      expect(created).toMatchObject({
        oneTimeWebhookUrl: "https://hooks.sigo.sh/wh/wh_testtoken1234567890",
      });

      const updated = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.update, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
        expectedVersion: 1,
        name: "Updated",
      });
      expect(updated).toMatchObject({ routine: { version: 2, name: "Updated" } });

      const toggled = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.toggle, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
        enabled: false,
      });
      expect(toggled).toMatchObject({ routine: { enabled: false } });

      const deleted = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.remove, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
      });
      expect(deleted).toEqual({ deleted: true, routineId: SAMPLE_ROUTINE_PROTO.id });

      const ran = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.runNow, {
        routineId: SAMPLE_ROUTINE_PROTO.id,
      });
      expect(ran).toMatchObject({ executed: true, queued: false });

      const checked = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.checkConditions, {
        force: true,
      });
      expect(checked).toMatchObject({ checked: [{ state: "armed", value: 0 }] });

      const ingested = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.ingestWebhook, {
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

      const muted = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.setMute, {
        botId: SAMPLE_ROUTINE_PROTO.botId,
        muted: false,
      });
      expect(muted).toEqual({ botId: SAMPLE_ROUTINE_PROTO.botId, notificationsMuted: false });

      const claimed = await callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.claimProposalUrl, {
        cardId: "card_1",
      });
      expect(claimed).toEqual({ oneTimeWebhookUrl: null, routineId: null });
    } finally {
      rpc.dispose();
      clientSession.close();
      server.dispose();
      serverSession.close();
    }
  });

  it("maps domain RPC errors and falls back for unknown paths", async () => {
    const [clientCarrier, serverCarrier] = createInMemoryCarrierPair();
    const serverSession = await openLocalSession(serverCarrier, "responder");
    const server = createDaemonRpcServer(serverSession);

    server.handleUnary(RoutinesService.method.getRoutine, () => {
      throw new DaemonRpcError(
        StatusCode.NOT_FOUND,
        ROUTINE_NOT_FOUND_DOMAIN_CODE,
        "Routine not found.",
      );
    });
    server.handleUnary(RoutinesService.method.updateRoutine, () => {
      throw new DaemonRpcError(
        StatusCode.FAILED_PRECONDITION,
        VERSION_CONFLICT_DOMAIN_CODE,
        "Version conflict.",
      );
    });

    const clientSession = await openLocalSession(clientCarrier, "initiator");
    const rpc = createDaemonRpcClient(clientSession, { acceptServerStreams: false });
    try {
      await expect(
        callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.get, { routineId: "rtn_missing12345" }),
      ).rejects.toBeInstanceOf(ProtoRoutineRpcError);
      await expect(
        callProtoRoutineRoute(rpc, ROUTINE_API_PATHS.update, {
          routineId: "rtn_missing12345",
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ domainCode: VERSION_CONFLICT_DOMAIN_CODE });

      const fallbackCalls: string[] = [];
      const fallback: RoutineApiTransport = {
        async postJson(path) {
          fallbackCalls.push(path);
          return { ok: true };
        },
      };
      const transport = createProtoRoutineTransport(() => {
        throw new Error("should not open carrier for non-routine path");
      }, fallback);
      await expect(transport.postJson("/api/other", {})).resolves.toEqual({ ok: true });
      expect(fallbackCalls).toEqual(["/api/other"]);
    } finally {
      rpc.dispose();
      clientSession.close();
      server.dispose();
      serverSession.close();
    }
  });
});
