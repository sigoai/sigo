import { RoutinesService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import {
  checkConditionsResponseSchema,
  claimProposalWebhookUrlResponseSchema,
  deleteRoutineResponseSchema,
  ingestSealedWebhookResponseSchema,
  runRoutineNowResponseSchema,
  setBotRoutineMuteResponseSchema,
  type CheckConditionsRequest,
  type CheckConditionsResponse,
  type ClaimProposalWebhookUrlRequest,
  type ClaimProposalWebhookUrlResponse,
  type CreateRoutineRequest,
  type CreateRoutineResponse,
  type DeleteRoutineRequest,
  type DeleteRoutineResponse,
  type GetRoutineRequest,
  type GetRoutineResponse,
  type IngestSealedWebhookRequest,
  type IngestSealedWebhookResponse,
  type ListRoutinesRequest,
  type ListRoutinesResponse,
  type RunRoutineNowRequest,
  type RunRoutineNowResponse,
  type SetBotRoutineMuteRequest,
  type SetBotRoutineMuteResponse,
  type ToggleRoutineRequest,
  type ToggleRoutineResponse,
  type UpdateRoutineRequest,
  type UpdateRoutineResponse,
} from "../contract.ts";
import {
  decodeProtoRoutineOutput,
  decodeProtoRoutineSummary,
  encodeProtoSealedDelivery,
  encodeProtoTriggerInput,
} from "./proto-routines-codec.ts";

export async function listRoutines(
  rpc: DaemonRpcClient,
  input: ListRoutinesRequest = {},
  signal?: AbortSignal,
): Promise<ListRoutinesResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.listRoutines,
    { botId: input.botId ?? "" },
    signal && { signal },
  );
  return {
    routines: resp.routines.map(decodeProtoRoutineSummary),
    notificationsMuted: resp.notificationsMuted,
    nextScheduledWakeAt: resp.hasNextScheduledWakeAt ? resp.nextScheduledWakeAt : null,
  };
}

export async function getRoutine(
  rpc: DaemonRpcClient,
  input: GetRoutineRequest,
  signal?: AbortSignal,
): Promise<GetRoutineResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.getRoutine,
    { routineId: input.routineId },
    signal && { signal },
  );
  if (!resp.routine) throw new Error("Missing routine in GetRoutineResponse.");
  return {
    routine: decodeProtoRoutineSummary(resp.routine),
    outputs: resp.outputs.map(decodeProtoRoutineOutput),
  };
}

export async function createRoutine(
  rpc: DaemonRpcClient,
  input: CreateRoutineRequest,
  signal?: AbortSignal,
): Promise<CreateRoutineResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.createRoutine,
    {
      botId: input.botId,
      name: input.name.trim(),
      instructions: input.instructions.trim(),
      trigger: encodeProtoTriggerInput(input.trigger),
      modelSlot: input.modelSlot ?? "",
      hasEnabled: input.enabled !== undefined,
      enabled: input.enabled ?? true,
      hasCooldownMs: input.cooldownMs !== undefined,
      cooldownMs: input.cooldownMs ?? 0,
    },
    signal && { signal },
  );
  if (!resp.routine) throw new Error("Missing routine in CreateRoutineResponse.");
  return {
    routine: decodeProtoRoutineSummary(resp.routine),
    ...(resp.oneTimeWebhookUrl.length > 0 && {
      oneTimeWebhookUrl: resp.oneTimeWebhookUrl,
    }),
  };
}

export async function updateRoutine(
  rpc: DaemonRpcClient,
  input: UpdateRoutineRequest,
  signal?: AbortSignal,
): Promise<UpdateRoutineResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.updateRoutine,
    {
      routineId: input.routineId,
      hasExpectedVersion: input.expectedVersion !== undefined,
      expectedVersion: input.expectedVersion ?? 0,
      hasName: input.name !== undefined,
      name: input.name?.trim() ?? "",
      hasInstructions: input.instructions !== undefined,
      instructions: input.instructions?.trim() ?? "",
      ...(input.trigger && { trigger: encodeProtoTriggerInput(input.trigger) }),
      hasModelSlot: input.modelSlot !== undefined,
      modelSlot: input.modelSlot ?? "",
      hasEnabled: input.enabled !== undefined,
      enabled: input.enabled ?? false,
      hasCooldownMs: input.cooldownMs !== undefined,
      cooldownMs: input.cooldownMs ?? 0,
      rotateWebhookToken: input.rotateWebhookToken ?? false,
    },
    signal && { signal },
  );
  if (!resp.routine) throw new Error("Missing routine in UpdateRoutineResponse.");
  return {
    routine: decodeProtoRoutineSummary(resp.routine),
    ...(resp.oneTimeWebhookUrl.length > 0 && {
      oneTimeWebhookUrl: resp.oneTimeWebhookUrl,
    }),
  };
}

export async function toggleRoutine(
  rpc: DaemonRpcClient,
  input: ToggleRoutineRequest,
  signal?: AbortSignal,
): Promise<ToggleRoutineResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.toggleRoutine,
    {
      routineId: input.routineId,
      enabled: input.enabled,
      hasExpectedVersion: input.expectedVersion !== undefined,
      expectedVersion: input.expectedVersion ?? 0,
    },
    signal && { signal },
  );
  if (!resp.routine) throw new Error("Missing routine in ToggleRoutineResponse.");
  return {
    routine: decodeProtoRoutineSummary(resp.routine),
  };
}

export async function deleteRoutine(
  rpc: DaemonRpcClient,
  input: DeleteRoutineRequest,
  signal?: AbortSignal,
): Promise<DeleteRoutineResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.deleteRoutine,
    {
      routineId: input.routineId,
      hasExpectedVersion: input.expectedVersion !== undefined,
      expectedVersion: input.expectedVersion ?? 0,
    },
    signal && { signal },
  );
  return deleteRoutineResponseSchema.parse({
    deleted: resp.deleted,
    routineId: resp.routineId,
  });
}

export async function runRoutineNow(
  rpc: DaemonRpcClient,
  input: RunRoutineNowRequest,
  signal?: AbortSignal,
): Promise<RunRoutineNowResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.runRoutineNow,
    {
      routineId: input.routineId,
      triggerSummary: input.triggerSummary?.trim() ?? "",
    },
    signal && { signal },
  );
  return runRoutineNowResponseSchema.parse({
    executed: resp.executed,
    queued: resp.queued,
    ...(resp.turnId.length > 0 && { turnId: resp.turnId }),
    ...(resp.output && { output: decodeProtoRoutineOutput(resp.output) }),
    ...(resp.reason.length > 0 && { reason: resp.reason }),
  });
}

export async function checkConditions(
  rpc: DaemonRpcClient,
  input: CheckConditionsRequest = {},
  signal?: AbortSignal,
): Promise<CheckConditionsResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.checkConditions,
    {
      botId: input.botId ?? "",
      routineId: input.routineId ?? "",
      force: input.force ?? false,
    },
    signal && { signal },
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

export async function ingestSealedWebhook(
  rpc: DaemonRpcClient,
  input: IngestSealedWebhookRequest,
  signal?: AbortSignal,
): Promise<IngestSealedWebhookResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.ingestSealedWebhook,
    {
      delivery: encodeProtoSealedDelivery(input.delivery),
    },
    signal && { signal },
  );
  return ingestSealedWebhookResponseSchema.parse({
    outcome: resp.outcome,
    ack: resp.ack,
    ...(resp.routineId.length > 0 && { routineId: resp.routineId }),
    ...(resp.turnId.length > 0 && { turnId: resp.turnId }),
    ...(resp.hasCoalescedCount && { coalescedCount: resp.coalescedCount }),
  });
}

export async function setBotRoutineMute(
  rpc: DaemonRpcClient,
  input: SetBotRoutineMuteRequest,
  signal?: AbortSignal,
): Promise<SetBotRoutineMuteResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.setBotRoutineMute,
    { botId: input.botId, muted: input.muted },
    signal && { signal },
  );
  return setBotRoutineMuteResponseSchema.parse({
    botId: resp.botId,
    notificationsMuted: resp.notificationsMuted,
  });
}

export async function claimProposalWebhookUrl(
  rpc: DaemonRpcClient,
  input: ClaimProposalWebhookUrlRequest,
  signal?: AbortSignal,
): Promise<ClaimProposalWebhookUrlResponse> {
  const resp = await rpc.unary(
    RoutinesService.method.claimProposalWebhookUrl,
    { cardId: input.cardId },
    signal && { signal },
  );
  return claimProposalWebhookUrlResponseSchema.parse({
    oneTimeWebhookUrl: resp.hasOneTimeWebhookUrl ? resp.oneTimeWebhookUrl : null,
    routineId: resp.hasRoutineId ? resp.routineId : null,
  });
}
