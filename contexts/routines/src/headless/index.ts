import type { ConditionStateKind, RoutineModelSlot, RoutineTriggerKind } from "../contract.ts";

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
