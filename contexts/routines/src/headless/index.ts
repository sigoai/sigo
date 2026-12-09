import type {
  ConditionStateKind,
  RoutineModelSlot,
  RoutineSummary,
  RoutineTriggerKind,
} from "../contract.ts";

export { ROUTINES_NAMESPACE, ROUTINES_TABLE_PREFIX } from "../contract.ts";

export interface PartitionedRoutines {
  readonly schedules: readonly RoutineSummary[];
  readonly conditions: readonly RoutineSummary[];
  readonly webhooks: readonly RoutineSummary[];
}

/** Partition a Bot's routines into Schedule, Condition, and Webhook groups for settings lists. */
export function partitionRoutinesByKind(routines: readonly RoutineSummary[]): PartitionedRoutines {
  const schedules: RoutineSummary[] = [];
  const conditions: RoutineSummary[] = [];
  const webhooks: RoutineSummary[] = [];
  for (const routine of routines) {
    if (routine.trigger.kind === "schedule") schedules.push(routine);
    else if (routine.trigger.kind === "condition") conditions.push(routine);
    else webhooks.push(routine);
  }
  return { schedules, conditions, webhooks };
}

/** Human-readable trigger badge label matching canonical Sigo vocabulary. */
export function formatTriggerKindLabel(kind: RoutineTriggerKind): string {
  switch (kind) {
    case "schedule":
      return "Schedule";
    case "condition":
      return "Condition";
    case "webhook":
      return "Webhook";
  }
}

/** Human-readable hysteresis state label for Condition routines. */
export function formatConditionStateLabel(state: ConditionStateKind): string {
  switch (state) {
    case "uninitialized":
      return "Capturing baseline";
    case "armed":
      return "Armed";
    case "triggered":
      return "Triggered (awaiting reset)";
  }
}

/** Human-readable model slot label for routine forms and cards. */
export function formatModelSlotLabel(slot: RoutineModelSlot): string {
  return slot === "brain" ? "Main brain model" : "Fast routine model";
}

export * from "./queries.ts";
