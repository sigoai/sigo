import {
  DEFAULT_CONDITION_POLL_INTERVAL_MS,
  DEFAULT_ROUTINE_COOLDOWN_MS,
  type ConditionOperator,
  type RepositoryConditionMetric,
  type RoutineModelSlot,
  type RoutineSummary,
  type RoutineTriggerInput,
  type RoutineTriggerKind,
} from "@sigo/routines/contract";

import {
  localOffsetMinutes,
  presetToUtcCron,
  utcCronToPreset,
  type SchedulePreset,
} from "./routine-schedule.ts";

/** How a schedule repeats in the form: a local-time preset, an interval, or a raw UTC cron. */
export type RoutineRepeat = SchedulePreset | "interval" | "cron";

export interface RoutineFormState {
  readonly mode: "create" | "edit";
  readonly editingId?: string | undefined;
  readonly editingVersion?: number | undefined;
  readonly name: string;
  readonly instructions: string;
  readonly triggerKind: RoutineTriggerKind;
  readonly repeat: RoutineRepeat;
  /** Local `HH:MM` of a preset schedule. */
  readonly time: string;
  readonly cron: string;
  readonly intervalMinutes: string;
  readonly repoPath: string;
  readonly repoMetric: RepositoryConditionMetric;
  readonly operator: ConditionOperator;
  readonly threshold: string;
  readonly rearmThreshold: string;
  readonly pollIntervalSeconds: string;
  readonly hmacHeader: string;
  readonly hmacSecret: string;
  readonly modelSlot: RoutineModelSlot;
  readonly cooldownMinutes: string;
}

export function defaultFormState(): RoutineFormState {
  return {
    mode: "create",
    name: "",
    instructions: "",
    triggerKind: "schedule",
    repeat: "weekdays",
    time: "09:00",
    cron: "0 9 * * 1-5",
    intervalMinutes: "60",
    repoPath: ".",
    repoMetric: "behind_count",
    operator: "gte",
    threshold: "5",
    rearmThreshold: "",
    pollIntervalSeconds: String(DEFAULT_CONDITION_POLL_INTERVAL_MS / 1000),
    hmacHeader: "x-hub-signature-256",
    hmacSecret: "",
    modelSlot: "routineCheap",
    cooldownMinutes: String(DEFAULT_ROUTINE_COOLDOWN_MS / 60_000),
  };
}

export function formStateFromRoutine(
  routine: RoutineSummary,
  offsetMinutes: number = localOffsetMinutes(),
): RoutineFormState {
  const base = defaultFormState();
  const baseWithCommon: RoutineFormState = {
    ...base,
    mode: "edit",
    editingId: routine.id,
    editingVersion: routine.version,
    name: routine.name,
    instructions: routine.instructions,
    modelSlot: routine.modelSlot,
    cooldownMinutes: String(Math.round(routine.cooldownMs / 60_000)),
  };

  // It needs another trigger: the form offers a new one.
  if (!routine.trigger) return baseWithCommon;
  if (routine.trigger.kind === "schedule") {
    const cron = routine.trigger.cron ?? base.cron;
    const preset =
      routine.trigger.scheduleKind === "cron" ? utcCronToPreset(cron, offsetMinutes) : null;
    return {
      ...baseWithCommon,
      repeat: routine.trigger.scheduleKind === "interval" ? "interval" : (preset?.preset ?? "cron"),
      time: preset?.time ?? base.time,
      cron,
      intervalMinutes: String(
        Math.max(1, Math.round((routine.trigger.intervalMs ?? 3_600_000) / 60_000)),
      ),
    };
  }
  if (routine.trigger.kind === "condition") {
    return {
      ...baseWithCommon,
      triggerKind: "condition",
      repoPath: routine.trigger.source.repoPath,
      repoMetric: routine.trigger.source.metric,
      operator: routine.trigger.operator,
      threshold: routine.trigger.threshold !== undefined ? String(routine.trigger.threshold) : "",
      rearmThreshold:
        routine.trigger.rearmThreshold !== undefined ? String(routine.trigger.rearmThreshold) : "",
      pollIntervalSeconds: String(Math.max(1, Math.round(routine.trigger.pollIntervalMs / 1000))),
    };
  }
  return {
    ...baseWithCommon,
    triggerKind: "webhook",
    hmacHeader: routine.trigger.hmacHeader ?? base.hmacHeader,
    hmacSecret: "",
  };
}

export function buildTriggerFromForm(
  form: RoutineFormState,
  offsetMinutes: number = localOffsetMinutes(),
): RoutineTriggerInput | null {
  if (form.triggerKind === "schedule") {
    if (form.repeat !== "interval") {
      const cron =
        form.repeat === "cron"
          ? form.cron.trim()
          : presetToUtcCron(form.repeat, form.time, offsetMinutes);
      if (!cron) return null;
      return { kind: "schedule", scheduleKind: "cron", cron, timezone: "UTC" };
    }
    const mins = Number(form.intervalMinutes);
    if (!Number.isFinite(mins) || mins <= 0) return null;
    return { kind: "schedule", scheduleKind: "interval", intervalMs: Math.round(mins * 60_000) };
  }

  if (form.triggerKind === "condition") {
    const pollSec = Number(form.pollIntervalSeconds);
    const pollIntervalMs =
      Number.isFinite(pollSec) && pollSec >= 1 ? Math.round(pollSec * 1000) : 60_000;
    const parsedThreshold = form.threshold.trim() ? Number(form.threshold) : undefined;
    const parsedRearm = form.rearmThreshold.trim() ? Number(form.rearmThreshold) : undefined;
    if (
      form.operator !== "changed" &&
      (parsedThreshold === undefined || !Number.isFinite(parsedThreshold))
    ) {
      return null;
    }
    if (!form.repoPath.trim()) return null;
    return {
      kind: "condition",
      source: {
        sourceKind: "repository",
        repoPath: form.repoPath.trim(),
        metric: form.repoMetric,
      },
      operator: form.operator,
      ...(parsedThreshold !== undefined && { threshold: parsedThreshold }),
      ...(parsedRearm !== undefined &&
        Number.isFinite(parsedRearm) && { rearmThreshold: parsedRearm }),
      pollIntervalMs,
    };
  }

  return {
    kind: "webhook",
    ...(form.hmacHeader.trim() && { hmacHeader: form.hmacHeader.trim() }),
    ...(form.hmacSecret.trim() && { hmacSecret: form.hmacSecret.trim() }),
    hmacAlgorithm: "sha256",
  };
}
