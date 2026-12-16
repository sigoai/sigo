import {
  createDaemonRpcClient,
  isDaemonRpcError,
  RoutinesService,
  StatusCode,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";
import { z } from "zod";

import type { RoutineApiTransport } from "../client.ts";
import {
  checkConditionsRequestSchema,
  checkConditionsResponseSchema,
  claimProposalWebhookUrlRequestSchema,
  claimProposalWebhookUrlResponseSchema,
  createRoutineRequestSchema,
  createRoutineResponseSchema,
  deleteRoutineRequestSchema,
  deleteRoutineResponseSchema,
  getRoutineRequestSchema,
  getRoutineResponseSchema,
  ingestSealedWebhookRequestSchema,
  ingestSealedWebhookResponseSchema,
  listRoutinesRequestSchema,
  listRoutinesResponseSchema,
  ROUTINE_API_PATHS,
  runRoutineNowRequestSchema,
  runRoutineNowResponseSchema,
  setBotRoutineMuteRequestSchema,
  setBotRoutineMuteResponseSchema,
  toggleRoutineRequestSchema,
  toggleRoutineResponseSchema,
  updateRoutineRequestSchema,
  updateRoutineResponseSchema,
} from "../contract.ts";
import {
  decodeProtoRoutineOutput,
  decodeProtoRoutineSummary,
  encodeProtoSealedDelivery,
  encodeProtoTriggerInput,
} from "./proto-routines-codec.ts";

/** All 11 Routine routes served by `sigo.routines.v1.RoutinesService` inside `sigo-runtime`. */
export const PROTO_ROUTINE_PATHS: ReadonlySet<string> = new Set([
  ROUTINE_API_PATHS.list,
  ROUTINE_API_PATHS.get,
  ROUTINE_API_PATHS.create,
  ROUTINE_API_PATHS.update,
  ROUTINE_API_PATHS.toggle,
  ROUTINE_API_PATHS.remove,
  ROUTINE_API_PATHS.runNow,
  ROUTINE_API_PATHS.checkConditions,
  ROUTINE_API_PATHS.ingestWebhook,
  ROUTINE_API_PATHS.setMute,
  ROUTINE_API_PATHS.claimProposalUrl,
]);

/** Typed RPC error surfaced when a `RoutinesService` proto call returns a non-OK trailer. */
export class ProtoRoutineRpcError extends Error {
  override name = "ProtoRoutineRpcError";
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;

  constructor(status: StatusCode, domainCode: string, message: string) {
    super(domainCode ? `${domainCode}: ${message}` : message);
    this.status = status;
    this.domainCode = domainCode;
    this.rpcMessage = message;
  }
}

function mapRoutineRpcError(error: unknown): never {
  if (isDaemonRpcError(error)) {
    throw new ProtoRoutineRpcError(error.status, error.domainCode, error.rpcMessage);
  }
  throw error;
}

/** Invoke a `RoutinesService` Protobuf RPC corresponding to a `/api/routines*` contract route. */
export async function callProtoRoutineRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const callOptions = signal ? { signal } : undefined;
  try {
    if (path === ROUTINE_API_PATHS.list) {
      const req = listRoutinesRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.listRoutines,
        { botId: req.botId ?? "" },
        callOptions,
      );
      return listRoutinesResponseSchema.parse({
        routines: resp.routines.map(decodeProtoRoutineSummary),
        notificationsMuted: resp.notificationsMuted,
        nextScheduledWakeAt: resp.hasNextScheduledWakeAt ? resp.nextScheduledWakeAt : null,
      });
    }

    if (path === ROUTINE_API_PATHS.get) {
      const req = getRoutineRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.getRoutine,
        { routineId: req.routineId },
        callOptions,
      );
      if (!resp.routine) throw new Error("Missing routine in GetRoutineResponse.");
      return getRoutineResponseSchema.parse({
        routine: decodeProtoRoutineSummary(resp.routine),
        outputs: resp.outputs.map(decodeProtoRoutineOutput),
      });
    }

    if (path === ROUTINE_API_PATHS.create) {
      const req = createRoutineRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.createRoutine,
        {
          botId: req.botId,
          name: req.name,
          instructions: req.instructions,
          trigger: encodeProtoTriggerInput(req.trigger),
          modelSlot: req.modelSlot ?? "",
          hasEnabled: req.enabled !== undefined,
          enabled: req.enabled ?? true,
          hasCooldownMs: req.cooldownMs !== undefined,
          cooldownMs: req.cooldownMs ?? 0,
        },
        callOptions,
      );
      if (!resp.routine) throw new Error("Missing routine in CreateRoutineResponse.");
      return createRoutineResponseSchema.parse({
        routine: decodeProtoRoutineSummary(resp.routine),
        ...(resp.oneTimeWebhookUrl.length > 0 && {
          oneTimeWebhookUrl: resp.oneTimeWebhookUrl,
        }),
      });
    }

    if (path === ROUTINE_API_PATHS.update) {
      const req = updateRoutineRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.updateRoutine,
        {
          routineId: req.routineId,
          hasExpectedVersion: req.expectedVersion !== undefined,
          expectedVersion: req.expectedVersion ?? 0,
          hasName: req.name !== undefined,
          name: req.name ?? "",
          hasInstructions: req.instructions !== undefined,
          instructions: req.instructions ?? "",
          ...(req.trigger && { trigger: encodeProtoTriggerInput(req.trigger) }),
          hasModelSlot: req.modelSlot !== undefined,
          modelSlot: req.modelSlot ?? "",
          hasEnabled: req.enabled !== undefined,
          enabled: req.enabled ?? false,
          hasCooldownMs: req.cooldownMs !== undefined,
          cooldownMs: req.cooldownMs ?? 0,
          rotateWebhookToken: req.rotateWebhookToken ?? false,
        },
        callOptions,
      );
      if (!resp.routine) throw new Error("Missing routine in UpdateRoutineResponse.");
      return updateRoutineResponseSchema.parse({
        routine: decodeProtoRoutineSummary(resp.routine),
        ...(resp.oneTimeWebhookUrl.length > 0 && {
          oneTimeWebhookUrl: resp.oneTimeWebhookUrl,
        }),
      });
    }

    if (path === ROUTINE_API_PATHS.toggle) {
      const req = toggleRoutineRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.toggleRoutine,
        {
          routineId: req.routineId,
          enabled: req.enabled,
          hasExpectedVersion: req.expectedVersion !== undefined,
          expectedVersion: req.expectedVersion ?? 0,
        },
        callOptions,
      );
      if (!resp.routine) throw new Error("Missing routine in ToggleRoutineResponse.");
      return toggleRoutineResponseSchema.parse({
        routine: decodeProtoRoutineSummary(resp.routine),
      });
    }

    if (path === ROUTINE_API_PATHS.remove) {
      const req = deleteRoutineRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.deleteRoutine,
        {
          routineId: req.routineId,
          hasExpectedVersion: req.expectedVersion !== undefined,
          expectedVersion: req.expectedVersion ?? 0,
        },
        callOptions,
      );
      return deleteRoutineResponseSchema.parse({
        deleted: resp.deleted,
        routineId: resp.routineId,
      });
    }

    if (path === ROUTINE_API_PATHS.runNow) {
      const req = runRoutineNowRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.runRoutineNow,
        {
          routineId: req.routineId,
          triggerSummary: req.triggerSummary ?? "",
        },
        callOptions,
      );
      return runRoutineNowResponseSchema.parse({
        executed: resp.executed,
        queued: resp.queued,
        ...(resp.turnId.length > 0 && { turnId: resp.turnId }),
        ...(resp.output && { output: decodeProtoRoutineOutput(resp.output) }),
        ...(resp.reason.length > 0 && { reason: resp.reason }),
      });
    }

    if (path === ROUTINE_API_PATHS.checkConditions) {
      const req = checkConditionsRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.checkConditions,
        {
          botId: req.botId ?? "",
          routineId: req.routineId ?? "",
          force: req.force ?? false,
        },
        callOptions,
      );
      return checkConditionsResponseSchema.parse({
        checked: resp.checked.map((item) => {
          const base = {
            routineId: item.routineId,
            state: item.state,
            fired: item.fired,
            rearmed: item.rearmed,
            value: item.hasValue ? item.value : null,
            fingerprint: item.hasFingerprint ? item.fingerprint : null,
          };
          return item.error.length > 0 ? Object.assign(base, { error: item.error }) : base;
        }),
      });
    }

    if (path === ROUTINE_API_PATHS.ingestWebhook) {
      const req = ingestSealedWebhookRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.ingestSealedWebhook,
        {
          delivery: encodeProtoSealedDelivery(req.delivery),
        },
        callOptions,
      );
      return ingestSealedWebhookResponseSchema.parse({
        outcome: resp.outcome,
        ack: resp.ack,
        ...(resp.routineId.length > 0 && { routineId: resp.routineId }),
        ...(resp.turnId.length > 0 && { turnId: resp.turnId }),
        ...(resp.hasCoalescedCount && { coalescedCount: resp.coalescedCount }),
      });
    }

    if (path === ROUTINE_API_PATHS.setMute) {
      const req = setBotRoutineMuteRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.setBotRoutineMute,
        { botId: req.botId, muted: req.muted },
        callOptions,
      );
      return setBotRoutineMuteResponseSchema.parse({
        botId: resp.botId,
        notificationsMuted: resp.notificationsMuted,
      });
    }

    if (path === ROUTINE_API_PATHS.claimProposalUrl) {
      const req = claimProposalWebhookUrlRequestSchema.parse(body);
      const resp = await rpc.unary(
        RoutinesService.method.claimProposalWebhookUrl,
        { cardId: req.cardId },
        callOptions,
      );
      return claimProposalWebhookUrlResponseSchema.parse({
        oneTimeWebhookUrl: resp.hasOneTimeWebhookUrl ? resp.oneTimeWebhookUrl : null,
        routineId: resp.hasRoutineId ? resp.routineId : null,
      });
    }
  } catch (error) {
    mapRoutineRpcError(error);
  }
  throw new Error(`Unsupported proto Routine route: ${path}`);
}

/**
 * Create a `RoutineApiTransport` routing all 11 `/api/routines*` calls over `RoutinesService`
 * Protobuf RPCs while delegating any unknown paths to `fallback`.
 */
export function createProtoRoutineTransport(
  openCarrier: (signal?: AbortSignal) => Carrier | Promise<Carrier>,
  fallback: RoutineApiTransport,
): RoutineApiTransport {
  return {
    async postJson(path, body, signal) {
      if (!PROTO_ROUTINE_PATHS.has(path)) {
        return fallback.postJson(path, body, signal);
      }
      const parsedBody = z.record(z.string(), z.unknown()).safeParse(body);
      const payload = parsedBody.success ? parsedBody.data : {};
      const carrier = await openCarrier(signal);
      const session = await openLocalSession(carrier, "initiator");
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      try {
        return await callProtoRoutineRoute(rpc, path, payload, signal);
      } finally {
        rpc.dispose();
        session.close();
      }
    },
  };
}
