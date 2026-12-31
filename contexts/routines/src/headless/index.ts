import type { ConditionStateKind, RoutineSummary, RoutineTriggerKind } from "../contract.ts";
import { formatRoutineTrigger, localOffsetMinutes } from "./routine-schedule.ts";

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

/** The Routines of a Bot in a few words: when the only one runs, or how many are on. */
export function routinesSummary(
  routines: readonly Pick<RoutineSummary, "enabled" | "trigger">[],
): string {
  const active = routines.filter(({ enabled }) => enabled);
  const [first] = active;
  if (!first) return routines.length > 0 ? "Off" : "None";
  if (first.trigger && active.length === 1)
    return formatRoutineTrigger(first.trigger, localOffsetMinutes());
  return `${active.length} on`;
}

export * from "./queries.ts";

export * from "./history.ts";
export * from "./routine-schedule.ts";
export * from "./use-history.ts";
