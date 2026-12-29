import {
  ConditionSourceSchema,
  ConditionTriggerSchema,
  createProto,
  RoutineWaitReason,
  ScheduleTriggerSchema,
  WebhookTriggerInputSchema,
  type MessageInit,
  type ConditionStateSnapshot as ProtoConditionStateSnapshot,
  type RoutineHit as ProtoRoutineHit,
  type RoutineSummary as ProtoRoutineSummary,
  type RoutineTrigger as ProtoRoutineTrigger,
  type RoutineTriggerInput as ProtoRoutineTriggerInput,
  type SealedWebhookDelivery,
} from "@sigo/daemon-protocol";

import {
  conditionOperatorSchema,
  conditionStateSnapshotSchema,
  repositoryConditionMetricSchema,
  routineHitSchema,
  routineSummarySchema,
  type ConditionStateSnapshot,
  type RoutineHit,
  type RoutineSummary,
  type RoutineTrigger,
  type RoutineTriggerInput,
  type IngestSealedWebhookRequest,
} from "../contract.ts";

export function encodeProtoTriggerInput(
  input: RoutineTriggerInput,
): MessageInit<ProtoRoutineTriggerInput> {
  if (input.kind === "schedule") {
    return {
      trigger: {
        case: "schedule",
        value: createProto(ScheduleTriggerSchema, {
          scheduleKind: input.scheduleKind,
          hasIntervalMs: input.intervalMs !== undefined,
          intervalMs: input.intervalMs ?? 0,
          cron: input.cron?.trim() ?? "",
          timezone: input.timezone?.trim() ?? "",
        }),
      },
    };
  }
  if (input.kind === "condition") {
    return {
      trigger: {
        case: "condition",
        value: createProto(ConditionTriggerSchema, {
          source: createProto(ConditionSourceSchema, {
            sourceKind: input.source.sourceKind,
            repoPath: input.source.repoPath.trim(),
            metric: input.source.metric,
          }),
          operator: input.operator,
          hasThreshold: input.threshold !== undefined,
          threshold: input.threshold ?? 0,
          hasRearmThreshold: input.rearmThreshold !== undefined,
          rearmThreshold: input.rearmThreshold ?? 0,
          pollIntervalMs: input.pollIntervalMs,
        }),
      },
    };
  }
  return {
    trigger: {
      case: "webhook",
      value: createProto(WebhookTriggerInputSchema, {
        hmacHeader: input.hmacHeader?.trim() ?? "",
        hmacSecret: input.hmacSecret ?? "",
        hmacAlgorithm: input.hmacAlgorithm ?? "sha256",
        urlOrigin: input.urlOrigin ?? "",
      }),
    },
  };
}

export function encodeProtoSealedDelivery(
  delivery: IngestSealedWebhookRequest["delivery"],
): MessageInit<SealedWebhookDelivery> {
  return {
    deliveryId: delivery.deliveryId,
    routeId: delivery.routeId,
    botId: delivery.botId,
    receivedAt: delivery.receivedAt,
    box: {
      version: delivery.box.version,
      epk: delivery.box.epk,
      ciphertext: delivery.box.ciphertext,
    },
  };
}

/** `null` for a condition without a repository to watch: the Routine is off and needs a trigger. */
function decodeProtoTrigger(proto: ProtoRoutineTrigger | undefined): RoutineTrigger | null {
  const inner = proto?.trigger;
  if (!inner || inner.case === undefined) {
    throw new Error("Missing routine trigger in protobuf response.");
  }
  if (inner.case === "schedule") {
    const s = inner.value;
    return {
      kind: "schedule",
      scheduleKind: s.scheduleKind === "cron" ? "cron" : "interval",
      ...(s.hasIntervalMs && { intervalMs: s.intervalMs }),
      ...(s.cron.length > 0 && { cron: s.cron }),
      ...(s.timezone.length > 0 && { timezone: s.timezone }),
    };
  }
  if (inner.case === "condition") {
    const c = inner.value;
    const src = c.source;
    if (src?.sourceKind !== "repository") return null;
    return {
      kind: "condition",
      source: {
        sourceKind: "repository",
        repoPath: src.repoPath,
        metric: repositoryConditionMetricSchema.parse(src.metric),
      },
      operator: conditionOperatorSchema.parse(c.operator),
      ...(c.hasThreshold && { threshold: c.threshold }),
      ...(c.hasRearmThreshold && { rearmThreshold: c.rearmThreshold }),
      pollIntervalMs: c.pollIntervalMs,
    };
  }
  const w = inner.value;
  return {
    kind: "webhook",
    routeId: w.routeId,
    maskedUrl: w.maskedUrl,
    ...(w.hmacHeader.length > 0 && { hmacHeader: w.hmacHeader }),
    hmacAlgorithm: "sha256",
    hasHmacSecret: w.hasHmacSecret,
    relayRegistered: w.relayRegistered,
  };
}

export function decodeProtoConditionState(
  proto: ProtoConditionStateSnapshot,
): ConditionStateSnapshot {
  return conditionStateSnapshotSchema.parse({
    state: proto.state,
    baselineValue: proto.hasBaselineValue ? proto.baselineValue : null,
    lastValue: proto.hasLastValue ? proto.lastValue : null,
    lastFingerprint: proto.hasLastFingerprint ? proto.lastFingerprint : null,
    lastCheckedAt: proto.hasLastCheckedAt ? proto.lastCheckedAt : null,
    triggeredAt: proto.hasTriggeredAt ? proto.triggeredAt : null,
    rearmedAt: proto.hasRearmedAt ? proto.rearmedAt : null,
    consecutiveErrors: proto.consecutiveErrors,
    lastError: proto.hasLastError ? proto.lastError : null,
  });
}

export function decodeProtoRoutineSummary(proto: ProtoRoutineSummary): RoutineSummary {
  return routineSummarySchema.parse({
    id: proto.id,
    environmentId: proto.environmentId,
    botId: proto.botId,
    name: proto.name,
    instructions: proto.instructions,
    trigger: decodeProtoTrigger(proto.trigger),
    enabled: proto.enabled,
    cooldownMs: proto.cooldownMs,
    lastNotifiedAt: proto.hasLastNotifiedAt ? proto.lastNotifiedAt : null,
    lastFiredAt: proto.hasLastFiredAt ? proto.lastFiredAt : null,
    nextRunAt: proto.hasNextRunAt ? proto.nextRunAt : null,
    version: proto.version,
    ...(proto.conditionState && {
      conditionState: decodeProtoConditionState(proto.conditionState),
    }),
    createdAt: proto.createdAt,
    updatedAt: proto.updatedAt,
    canEnable: proto.canEnable,
    disabledReason: proto.hasDisabledReason ? proto.disabledReason : null,
  });
}

export function decodeProtoRoutineHit(proto: ProtoRoutineHit): RoutineHit {
  const state = proto.state;
  const reasons: Readonly<Record<number, string | null>> = {
    [RoutineWaitReason.UNSPECIFIED]: null,
    [RoutineWaitReason.MODEL]: "model",
    [RoutineWaitReason.CAPACITY]: "capacity",
    [RoutineWaitReason.PAUSED]: "paused",
    [RoutineWaitReason.OFFLINE]: "offline",
    [RoutineWaitReason.DECISION]: "decision",
    [RoutineWaitReason.QUOTA]: "quota",
  };
  return routineHitSchema.parse({
    id: proto.id,
    routineId: proto.routineId,
    botId: proto.botId,
    turnId: proto.turnId,
    conversationId: proto.conversationId,
    scheduledFor: proto.scheduledFor,
    manual: proto.manual,
    finishedAt: proto.finishedAt || null,
    triggerKind: proto.triggerKind,
    triggerSummary: proto.triggerSummary,
    state: {
      kind: state.case,
      ...(state.case === "reported" && { report: state.value }),
      ...(state.case === "waiting" && { reason: reasons[state.value] }),
      ...(state.case === "failed" && state.value),
    },
    tainted: proto.tainted,
    pushSuppressedReason: proto.pushSuppressedReason || null,
    createdAt: proto.createdAt,
  });
}
