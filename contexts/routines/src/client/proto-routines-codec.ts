import {
  ConditionSourceSchema,
  ConditionTriggerSchema,
  createProto,
  ScheduleTriggerSchema,
  WebhookTriggerInputSchema,
  type MessageInit,
  type ConditionStateSnapshot as ProtoConditionStateSnapshot,
  type RoutineOutputRecord as ProtoRoutineOutputRecord,
  type RoutineSummary as ProtoRoutineSummary,
  type RoutineTrigger as ProtoRoutineTrigger,
  type RoutineTriggerInput as ProtoRoutineTriggerInput,
  type SealedWebhookDelivery,
} from "@sigo/daemon-protocol";
import { z } from "zod";

import {
  conditionOperatorSchema,
  conditionStateSnapshotSchema,
  repositoryConditionMetricSchema,
  routineOutputRecordSchema,
  routineSummarySchema,
  type ConditionStateSnapshot,
  type RoutineOutputRecord,
  type RoutineSummary,
  type RoutineTrigger,
  type RoutineTriggerInput,
  type IngestSealedWebhookRequest,
} from "../contract.ts";

const jsonObjectSchema = z.record(z.string(), z.unknown());

function parseConnectorArgsJson(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = jsonObjectSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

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
          source: createProto(
            ConditionSourceSchema,
            input.source.sourceKind === "repository"
              ? {
                  sourceKind: "repository",
                  repoPath: input.source.repoPath.trim(),
                  metric: input.source.metric,
                  connectionId: "",
                  toolName: "",
                  argsJson: "",
                }
              : {
                  sourceKind: "connector",
                  repoPath: "",
                  metric: input.source.metric.trim(),
                  connectionId: input.source.connectionId.trim(),
                  toolName: input.source.toolName.trim(),
                  argsJson: JSON.stringify(input.source.args),
                },
          ),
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

function decodeProtoTrigger(proto: ProtoRoutineTrigger | undefined): RoutineTrigger {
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
    if (!src) {
      throw new Error("Missing condition source in protobuf response.");
    }
    const source =
      src.sourceKind === "connector"
        ? {
            sourceKind: "connector" as const,
            connectionId: src.connectionId,
            toolName: src.toolName,
            args: parseConnectorArgsJson(src.argsJson),
            metric: src.metric,
          }
        : {
            sourceKind: "repository" as const,
            repoPath: src.repoPath,
            metric: repositoryConditionMetricSchema.parse(src.metric),
          };
    return {
      kind: "condition",
      source,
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
    modelSlot: proto.modelSlot,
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
  });
}

export function decodeProtoRoutineOutput(proto: ProtoRoutineOutputRecord): RoutineOutputRecord {
  return routineOutputRecordSchema.parse({
    id: proto.id,
    routineId: proto.routineId,
    botId: proto.botId,
    turnId: proto.hasTurnId ? proto.turnId : null,
    triggerKind: proto.triggerKind,
    triggerSummary: proto.triggerSummary,
    outputText: proto.outputText,
    modelSlot: proto.modelSlot,
    tainted: proto.tainted,
    pushSuppressedReason: proto.hasPushSuppressedReason ? proto.pushSuppressedReason : null,
    createdAt: proto.createdAt,
  });
}
