import { randomBytes } from "node:crypto";

import { z } from "zod";

import {
  ROUTINE_VIEW_OUTPUT_LIMIT,
  WEBHOOK_DELIVERY_MAX_AGE_MS,
  formatTriggerSummary,
  type CheckConditionsRequest,
  type CheckConditionsResponse,
  type ConditionCheckOutcome,
  type RoutineOutputRecord,
  type RoutineSummary,
  type RunRoutineNowResponse,
} from "../contract.ts";
import { evaluateConditionStep, type ConditionReading } from "../domain/condition.ts";
import { buildRoutineView } from "../domain/routine-view.ts";
import { computeNextScheduleAt } from "../domain/schedule.ts";
import { formatUntrustedWebhookPayload } from "../domain/webhook.ts";
import { type RoutineServiceRuntime } from "./routine-service-runtime.ts";
import { RoutineServiceError } from "./routine-service-types.ts";

export interface ExecOperationsApi {
  executeRoutineHit(input: {
    readonly routine: RoutineSummary;
    readonly triggerSummary: string;
    readonly triggerInput: string;
    readonly operationId: string;
    readonly tainted: boolean;
    readonly now: number;
    readonly nextRunAtAfter?: number | null | undefined;
  }): Promise<RunRoutineNowResponse>;
  tickDueSchedules(nowOverride?: number): Promise<readonly RunRoutineNowResponse[]>;
  readConditionForRoutine(routine: RoutineSummary): Promise<ConditionReading>;
  checkConditions(
    input?: CheckConditionsRequest & { readonly now?: number },
  ): Promise<CheckConditionsResponse>;
  flushCoalescedDeliveries(routineId?: string, nowOverride?: number): Promise<number>;
  runRoutineNow(routineId: string, triggerSummary?: string): Promise<RunRoutineNowResponse>;
}

export function createExecOperations(runtime: RoutineServiceRuntime): ExecOperationsApi {
  const { options, store, execution, clock } = runtime;
  async function executeRoutineHit(input: {
    readonly routine: RoutineSummary;
    readonly triggerSummary: string;
    readonly triggerInput: string;
    readonly operationId: string;
    readonly tainted: boolean;
    readonly now: number;
    readonly nextRunAtAfter?: number | null | undefined;
  }): Promise<RunRoutineNowResponse> {
    const { routine, triggerSummary, triggerInput, operationId, tainted, now } = input;

    // Respect subscription quota window -> coalesce instead of failing or spamming.
    if (options.quota) {
      const quotaStatus = options.quota.checkSlotQuota(routine.botId, routine.modelSlot);
      if (quotaStatus.exhausted && quotaStatus.subscriptionKey) {
        options.quota.enqueueQuotaEvent({
          subscriptionKey: quotaStatus.subscriptionKey,
          botId: routine.botId,
          routineId: routine.id,
          source: `routine_${routine.trigger.kind}`,
          entityKey: `routine:${routine.id}`,
          payload: {
            routineId: routine.id,
            routineName: routine.name,
            triggerKind: routine.trigger.kind,
            triggerSummary,
            triggerInput: triggerInput.slice(0, 1200),
          },
        });
        if (input.nextRunAtAfter !== undefined) {
          store.setNextRunAt(routine.id, input.nextRunAtAfter, now);
        }
        return {
          executed: false,
          queued: true,
          reason: "quota_exhausted_coalesced",
        };
      }
    }

    const context = await execution.loadRoutineContext(routine.botId);
    if (!context.botActive) {
      if (input.nextRunAtAfter !== undefined) {
        store.setNextRunAt(routine.id, input.nextRunAtAfter, now);
      }
      return { executed: false, queued: false, reason: "bot_paused" };
    }

    const recentOutputs = store.listRecentOutputs(routine.id, ROUTINE_VIEW_OUTPUT_LIMIT);
    const view = buildRoutineView({
      routine,
      soul: context.soul,
      memory: context.memory,
      compactionMirror: context.compactionMirror,
      activeDecisions: context.activeDecisions,
      recentUserMessages: context.recentUserMessages,
      recentRoutineOutputs: recentOutputs,
      skillCatalogPrompt: context.skillCatalogPrompt,
      triggerSummary,
      triggerInput,
      tainted,
    });

    const result = await execution.executeRoutineTurn({
      botId: routine.botId,
      routine,
      view,
      operationId,
      triggerSummary,
    });

    const outputText = (result.outputText ?? "").trim();

    // Evaluate push notification suppression (Cooldown & per-Bot mute) WITHOUT suppressing execution.
    let pushSuppressedReason: "cooldown" | "bot_muted" | "paused" | null = null;
    if (!result.executed) {
      pushSuppressedReason = "paused";
    } else if (runtime.crud.isBotNotificationsMuted(routine.botId)) {
      pushSuppressedReason = "bot_muted";
    } else if (
      routine.cooldownMs > 0 &&
      routine.lastNotifiedAt !== null &&
      now - routine.lastNotifiedAt < routine.cooldownMs
    ) {
      pushSuppressedReason = "cooldown";
    }

    const notifiedAt = result.executed && pushSuppressedReason === null ? now : undefined;

    const outputRecord: RoutineOutputRecord = {
      id: `rout_${randomBytes(6).toString("hex")}`,
      routineId: routine.id,
      botId: routine.botId,
      turnId: result.turnId ?? null,
      triggerKind: routine.trigger.kind,
      triggerSummary,
      outputText: outputText || "(no output)",
      modelSlot: routine.modelSlot,
      tainted: view.tainted,
      pushSuppressedReason,
      createdAt: now,
    };

    store.sqlite.transaction((tx) => {
      if (result.executed) {
        store.recordOutput(outputRecord, tx);
        store.markRoutineFired(
          routine.id,
          {
            firedAt: now,
            ...(notifiedAt !== undefined && { notifiedAt }),
            ...(input.nextRunAtAfter !== undefined && { nextRunAt: input.nextRunAtAfter }),
          },
          tx,
        );
      } else if (input.nextRunAtAfter !== undefined) {
        store.setNextRunAt(routine.id, input.nextRunAtAfter, now, tx);
      }
    });

    if (result.executed && pushSuppressedReason === null && execution.onNotifyRoutineHit) {
      await execution.onNotifyRoutineHit({
        botId: routine.botId,
        routine,
        triggerSummary,
        outputText,
        ...(result.turnId !== undefined && { turnId: result.turnId }),
      });
    }

    return {
      executed: result.executed,
      queued: false,
      ...(result.turnId !== undefined && { turnId: result.turnId }),
      ...(result.executed && { output: outputRecord }),
      ...(result.reason !== undefined && { reason: result.reason }),
    };
  }

  async function tickDueSchedules(nowOverride?: number): Promise<readonly RunRoutineNowResponse[]> {
    const now = nowOverride ?? clock();
    const due = store.listDueRoutines("schedule", now);
    const results: RunRoutineNowResponse[] = [];
    for (const routine of due) {
      if (routine.trigger.kind !== "schedule") continue;
      const nextAt = computeNextScheduleAt(routine.trigger, now);
      const summary = `Scheduled tick (${formatTriggerSummary(routine.trigger)})`;
      const res = await executeRoutineHit({
        routine,
        triggerSummary: summary,
        triggerInput: `Scheduled execution at ${new Date(now).toISOString()}.`,
        operationId: `rtn_sched_${routine.id}_${routine.nextRunAt ?? now}`,
        tainted: false,
        now,
        nextRunAtAfter: nextAt,
      });
      results.push(res);
    }
    return results;
  }

  async function readConditionForRoutine(routine: RoutineSummary): Promise<ConditionReading> {
    if (routine.trigger.kind !== "condition") {
      throw new RoutineServiceError("invalid_request", "Not a condition routine.");
    }
    const source = routine.trigger.source;
    if (source.sourceKind === "repository") {
      if (!options.repositoryConditions) {
        throw new Error("RepositoryConditionPort is not configured.");
      }
      return options.repositoryConditions.readRepositoryCondition({
        repoPath: source.repoPath,
        metric: source.metric,
      });
    }
    if (!options.connectorConditions) {
      throw new Error("ConnectorConditionPort is not configured.");
    }
    return options.connectorConditions.readConnectorCondition({
      botId: routine.botId,
      connectionId: source.connectionId,
      toolName: source.toolName,
      args: source.args,
      metric: source.metric,
    });
  }

  async function checkConditions(
    input?: CheckConditionsRequest & { readonly now?: number },
  ): Promise<CheckConditionsResponse> {
    const now = input?.now ?? clock();
    let targets: RoutineSummary[];
    if (input?.routineId) {
      const one = store.getRoutine(input.routineId);
      targets = one && one.trigger.kind === "condition" && one.enabled ? [one] : [];
    } else if (input?.force) {
      targets = store
        .listRoutines(input.botId)
        .filter((r) => r.enabled && r.trigger.kind === "condition");
    } else {
      targets = store
        .listDueRoutines("condition", now)
        .filter((r) => (input?.botId ? r.botId === input.botId : true));
    }

    const outcomes: ConditionCheckOutcome[] = [];

    for (const routine of targets) {
      if (routine.trigger.kind !== "condition") continue;
      const previous = store.getConditionState(routine.id);
      const nextCheckAt = now + routine.trigger.pollIntervalMs;

      let reading: ConditionReading;
      try {
        reading = await readConditionForRoutine(routine);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Condition check failed.";
        store.saveConditionState(
          routine.id,
          {
            ...previous,
            lastCheckedAt: now,
            consecutiveErrors: previous.consecutiveErrors + 1,
            lastError: message.slice(0, 1000),
          },
          now,
        );
        store.setNextRunAt(routine.id, nextCheckAt, now);
        outcomes.push({
          routineId: routine.id,
          state: previous.state,
          fired: false,
          rearmed: false,
          value: previous.lastValue,
          fingerprint: previous.lastFingerprint,
          error: message,
        });
        continue;
      }

      const evaluation = evaluateConditionStep(routine.trigger, previous, reading, now);
      store.saveConditionState(routine.id, evaluation.nextState, now);

      if (evaluation.fired) {
        const summary = `Condition met: ${evaluation.reason ?? reading.summary}`;
        const triggerInput = JSON.stringify(
          {
            summary: reading.summary,
            reason: evaluation.reason,
            value: reading.value,
            fingerprint: reading.fingerprint,
            ...(reading.details !== undefined && { details: reading.details }),
            checkedAt: reading.checkedAt,
          },
          null,
          2,
        );
        await executeRoutineHit({
          routine,
          triggerSummary: summary,
          triggerInput,
          operationId: `rtn_cond_${routine.id}_${now}`,
          tainted: false,
          now,
          nextRunAtAfter: nextCheckAt,
        });
      } else {
        // Zero LLM calls when condition did not hit (initial baseline, armed below threshold, or deadband)!
        store.setNextRunAt(routine.id, nextCheckAt, now);
      }

      outcomes.push({
        routineId: routine.id,
        state: evaluation.nextState.state,
        fired: evaluation.fired,
        rearmed: evaluation.rearmed,
        value: evaluation.nextState.lastValue,
        fingerprint: evaluation.nextState.lastFingerprint,
      });
    }

    return { checked: outcomes };
  }

  async function flushCoalescedDeliveries(
    routineId?: string,
    nowOverride?: number,
  ): Promise<number> {
    const now = nowOverride ?? clock();
    const queued = store.listQueuedDeliveries(routineId);
    let flushedCount = 0;

    for (const item of queued) {
      // Skip deliveries that expired while sitting in the local queue beyond 5 minutes.
      if (now - item.receivedAt > WEBHOOK_DELIVERY_MAX_AGE_MS) {
        store.markDeliveryStatus(item.deliveryId, "expired", now);
        continue;
      }
      const routine = store.getRoutine(item.routineId);
      if (!routine || !routine.enabled) continue;

      let parsedBody = item.payloadSummary ?? "";
      let method = "POST";
      let headers: Record<string, string> = {};
      try {
        const parsed = z
          .object({
            method: z.string(),
            headers: z.record(z.string(), z.string()),
            body: z.string(),
          })
          .safeParse(JSON.parse(item.payloadSummary ?? "{}"));
        if (parsed.success) {
          method = parsed.data.method;
          headers = parsed.data.headers;
          parsedBody = parsed.data.body;
        }
      } catch {
        // Keep raw payload summary string if not structured JSON.
      }

      const wrapped = formatUntrustedWebhookPayload({
        routineName: routine.name,
        method,
        path: "/wh/redacted",
        headers,
        bodyText: parsedBody,
        coalescedCount: item.coalescedCount,
      });

      const summary =
        item.coalescedCount > 1
          ? `Inbound webhook (${item.coalescedCount} coalesced deliveries)`
          : `Inbound webhook (${method})`;

      const runResult = await executeRoutineHit({
        routine,
        triggerSummary: summary,
        triggerInput: wrapped.wrappedText,
        operationId: `rtn_wh_${item.deliveryId}`,
        tainted: true,
        now,
      });
      if (runResult.executed || runResult.queued) {
        store.markDeliveryStatus(item.deliveryId, "processed", now);
        flushedCount += 1;
      }
    }

    return flushedCount;
  }

  async function runRoutineNow(
    routineId: string,
    triggerSummary?: string,
  ): Promise<RunRoutineNowResponse> {
    const now = clock();
    const routine = store.getRoutine(routineId);
    if (!routine) {
      throw new RoutineServiceError("routine_not_found", `Routine "${routineId}" not found.`);
    }
    const summary = triggerSummary ?? `Manual trigger (${formatTriggerSummary(routine.trigger)})`;
    return executeRoutineHit({
      routine,
      triggerSummary: summary,
      triggerInput: `Manual run requested at ${new Date(now).toISOString()}.`,
      operationId: `rtn_manual_${routine.id}_${now}`,
      tainted: false,
      now,
    });
  }

  return {
    executeRoutineHit,
    tickDueSchedules,
    readConditionForRoutine,
    checkConditions,
    flushCoalescedDeliveries,
    runRoutineNow,
  };
}
