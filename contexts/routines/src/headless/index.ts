import type { ConditionStateKind, RoutineTriggerKind } from "../contract.ts";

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

export * from "./queries.ts";

export * from "./history.ts";
export * from "./routine-schedule.ts";
export * from "./use-history.ts";
