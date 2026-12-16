import type {
  CoalescedQuotaEvent as ProtoCoalescedQuotaEvent,
  CodingPlanChoice as ProtoCodingPlanChoice,
  CodingPlanChoices as ProtoCodingPlanChoices,
  CodingPlanReadiness as ProtoCodingPlanReadiness,
  DetectedCliAgent as ProtoDetectedCliAgent,
  ModelCredentialSummary as ProtoModelCredentialSummary,
  ModelReadiness as ProtoModelReadiness,
  ModelReadinessFix as ProtoModelReadinessFix,
  ModelSlotConfig as ProtoModelSlotConfig,
  ModelSlotTarget as ProtoModelSlotTarget,
  QuotaWindowState as ProtoQuotaWindowState,
} from "@sigo/daemon-protocol";
import {
  coalescedQuotaEventSchema,
  codingPlanChoicesSchema,
  codingPlanReadinessSchema,
  detectedCliAgentSchema,
  modelCredentialSummarySchema,
  modelReadinessFixSchema,
  modelReadinessSchema,
  modelSlotConfigSchema,
  modelSlotTargetSchema,
  quotaWindowStateSchema,
  type CoalescedQuotaEvent,
  type CodingPlanChoice,
  type CodingPlanChoices,
  type CodingPlanReadiness,
  type DetectedCliAgent,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelReadinessFix,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type QuotaWindowState,
} from "@sigo/model-access/contract";

export function encodeProtoSlotTarget(target: ModelSlotTarget): {
  mode: string;
  provider: string;
  modelId: string;
  credentialId: string;
  cliKind: string;
  effort: string;
} {
  return {
    mode: target.mode,
    provider: target.provider,
    modelId: target.modelId,
    credentialId: target.credentialId ?? "",
    cliKind: target.cliKind ?? "",
    effort: target.effort ?? "",
  };
}

export function decodeProtoCredential(proto: ProtoModelCredentialSummary): ModelCredentialSummary {
  return modelCredentialSummarySchema.parse({
    id: proto.id,
    environmentId: proto.environmentId,
    provider: proto.provider,
    mode: proto.mode,
    ...(proto.baseUrl.length > 0 && { baseUrl: proto.baseUrl }),
    keyLast4: proto.keyLast4,
    status: proto.status,
    checkedAt: proto.hasCheckedAt ? proto.checkedAt : null,
    ...(proto.region.length > 0 && { region: proto.region }),
    ...(proto.protocol.length > 0 && { protocol: proto.protocol }),
    createdAt: proto.createdAt,
    updatedAt: proto.updatedAt,
  });
}

export function decodeProtoDetectedCli(proto: ProtoDetectedCliAgent): DetectedCliAgent {
  return detectedCliAgentSchema.parse({
    id: proto.id,
    binary: proto.binary,
    displayName: proto.displayName,
    detected: proto.detected,
    status: proto.status,
    ...(proto.executablePath.length > 0 && { executablePath: proto.executablePath }),
    ...(proto.version.length > 0 && { version: proto.version }),
    brainAdapterKind: proto.brainAdapterKind,
    codingRunCommand: proto.codingRunCommand,
    updatedAt: proto.updatedAt,
  });
}

export function decodeProtoSlotTarget(proto: ProtoModelSlotTarget): ModelSlotTarget {
  return modelSlotTargetSchema.parse({
    mode: proto.mode,
    provider: proto.provider,
    modelId: proto.modelId,
    ...(proto.credentialId.length > 0 && { credentialId: proto.credentialId }),
    ...(proto.cliKind.length > 0 && { cliKind: proto.cliKind }),
    ...(proto.effort.length > 0 && { effort: proto.effort }),
  });
}

export function decodeProtoSlotConfig(proto: ProtoModelSlotConfig): ModelSlotConfig {
  if (!proto.brain || !proto.routineCheap) {
    throw new Error("Invalid ModelSlotConfig protobuf message: missing slot targets.");
  }
  return modelSlotConfigSchema.parse({
    botId: proto.botId,
    brain: decodeProtoSlotTarget(proto.brain),
    routineCheap: decodeProtoSlotTarget(proto.routineCheap),
    updatedAt: proto.updatedAt,
  });
}

function decodeProtoReadinessFix(proto: ProtoModelReadinessFix): ModelReadinessFix {
  switch (proto.kind) {
    case "install":
      return modelReadinessFixSchema.parse({
        kind: "install",
        codingPlan: proto.codingPlan,
        ...(proto.command.length > 0 && { command: proto.command }),
        guideUrl: proto.guideUrl,
      });
    case "sign_in":
      return modelReadinessFixSchema.parse({
        kind: "sign_in",
        codingPlan: proto.codingPlan,
        command: proto.command,
      });
    case "wait_for_reset":
      return modelReadinessFixSchema.parse({
        kind: "wait_for_reset",
        resetsAt: proto.hasResetsAt ? proto.resetsAt : null,
      });
    case "replace_key":
      return modelReadinessFixSchema.parse({
        kind: "replace_key",
        ...(proto.credentialId.length > 0 && { credentialId: proto.credentialId }),
      });
    case "add_credit":
      return modelReadinessFixSchema.parse({
        kind: "add_credit",
        ...(proto.credentialId.length > 0 && { credentialId: proto.credentialId }),
        ...(proto.providerName.length > 0 && { providerName: proto.providerName }),
        ...(proto.billingUrl.length > 0 && { billingUrl: proto.billingUrl }),
      });
    default:
      return modelReadinessFixSchema.parse({ kind: "open_model_settings" });
  }
}

export function decodeProtoReadiness(proto: ProtoModelReadiness): ModelReadiness {
  return modelReadinessSchema.parse({
    state: proto.state,
    ...(proto.codingPlan.length > 0 && { codingPlan: proto.codingPlan }),
    ...(proto.credentialId.length > 0 && { credentialId: proto.credentialId }),
    fix: proto.fix ? decodeProtoReadinessFix(proto.fix) : null,
    checkedAt: proto.hasCheckedAt ? proto.checkedAt : null,
  });
}

export function decodeProtoCodingPlanReadiness(
  proto: ProtoCodingPlanReadiness,
): CodingPlanReadiness {
  if (!proto.readiness) {
    throw new Error("Invalid CodingPlanReadiness protobuf message: missing readiness.");
  }
  return codingPlanReadinessSchema.parse({
    codingPlan: proto.codingPlan,
    displayName: proto.displayName,
    readiness: decodeProtoReadiness(proto.readiness),
  });
}

function decodeProtoCodingPlanChoice(proto: ProtoCodingPlanChoice): CodingPlanChoice {
  return {
    value: proto.value,
    name: proto.name,
    ...(proto.description.length > 0 && { description: proto.description }),
  };
}

export function decodeProtoCodingPlanChoices(proto: ProtoCodingPlanChoices): CodingPlanChoices {
  return codingPlanChoicesSchema.parse({
    codingPlan: proto.codingPlan,
    models: proto.models.map((model) => ({
      value: model.value,
      name: model.name,
      ...(model.description.length > 0 && { description: model.description }),
      ...(model.hasEfforts && {
        efforts: model.efforts.map(decodeProtoCodingPlanChoice),
      }),
    })),
    efforts: proto.efforts.map(decodeProtoCodingPlanChoice),
  });
}

export function decodeProtoQuotaWindow(proto: ProtoQuotaWindowState): QuotaWindowState {
  return quotaWindowStateSchema.parse({
    subscriptionKey: proto.subscriptionKey,
    environmentId: proto.environmentId,
    status: proto.status,
    exhaustedAt: proto.hasExhaustedAt ? proto.exhaustedAt : null,
    resetsAt: proto.hasResetsAt ? proto.resetsAt : null,
    probeCount: proto.probeCount,
    reason: proto.hasReason ? proto.reason : null,
    affectedBotIds: [...proto.affectedBotIds],
    queuedCount: proto.queuedCount,
    updatedAt: proto.updatedAt,
  });
}

export function decodeProtoCoalescedEvent(proto: ProtoCoalescedQuotaEvent): CoalescedQuotaEvent {
  let latestPayload: Record<string, unknown> = {};
  if (proto.latestPayloadJson.length > 0) {
    const parsed: unknown = JSON.parse(proto.latestPayloadJson);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      latestPayload = parsed as Record<string, unknown>;
    }
  }
  return coalescedQuotaEventSchema.parse({
    id: proto.id,
    subscriptionKey: proto.subscriptionKey,
    targetKey: proto.targetKey,
    botId: proto.botId,
    ...(proto.taskId.length > 0 && { taskId: proto.taskId }),
    ...(proto.routineId.length > 0 && { routineId: proto.routineId }),
    source: proto.source,
    entityKey: proto.entityKey,
    latestPayload,
    eventCount: proto.eventCount,
    firstSeenAt: proto.firstSeenAt,
    lastSeenAt: proto.lastSeenAt,
  });
}
