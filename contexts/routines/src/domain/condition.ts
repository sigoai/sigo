import type { ConditionStateSnapshot, ConditionTrigger } from "../contract.ts";

/** Deterministic probe output returned by a repository or connector condition reader (zero LLM calls). */
export interface ConditionReading {
  readonly value: number | null;
  readonly fingerprint: string | null;
  readonly summary: string;
  readonly details?: Record<string, unknown> | undefined;
  readonly checkedAt: number;
}

export interface ConditionEvaluationResult {
  readonly nextState: ConditionStateSnapshot;
  readonly fired: boolean;
  readonly rearmed: boolean;
  readonly reason?: string | undefined;
}

/** Initial uninitialized state snapshot persisted on Routine creation and reset on wake. */
export function createUninitializedConditionState(): ConditionStateSnapshot {
  return {
    state: "uninitialized",
    baselineValue: null,
    lastValue: null,
    lastFingerprint: null,
    lastCheckedAt: null,
    triggeredAt: null,
    rearmedAt: null,
    consecutiveErrors: 0,
    lastError: null,
  };
}

/**
 * Resolve the effective hysteresis re-arm threshold for a numeric `ConditionTrigger`.
 * Built-in hysteresis defaults apply whenever `rearmThreshold` is omitted so oscillating
 * metrics never re-trigger until they cross cleanly back across the deadband.
 */
export function resolveRearmThreshold(trigger: ConditionTrigger): number | null {
  if (trigger.operator === "changed") return null;
  const threshold = trigger.threshold ?? 0;
  if (trigger.rearmThreshold !== undefined) {
    return trigger.rearmThreshold;
  }
  if (trigger.operator === "gt" || trigger.operator === "gte") {
    if (threshold <= 1) return threshold - 1;
    return Math.floor(threshold * 0.8);
  }
  if (trigger.operator === "lt" || trigger.operator === "lte") {
    const margin = Math.max(1, Math.ceil(Math.abs(threshold) * 0.2));
    return threshold + margin;
  }
  // `increased`: delta relative to baseline; re-arms once delta falls back across hysteresis.
  if (threshold <= 1) return 0;
  return Math.max(0, Math.floor(threshold * 0.5));
}

function crossesFireThreshold(
  trigger: ConditionTrigger,
  reading: ConditionReading,
  previous: ConditionStateSnapshot,
): { readonly crossed: boolean; readonly reason?: string | undefined } {
  if (trigger.operator === "changed") {
    const prevFp = previous.lastFingerprint;
    const nextFp = reading.fingerprint ?? (reading.value !== null ? String(reading.value) : null);
    if (prevFp !== null && nextFp !== null && prevFp !== nextFp) {
      return { crossed: true, reason: `Changed from "${prevFp}" to "${nextFp}"` };
    }
    return { crossed: false };
  }

  if (reading.value === null) return { crossed: false };
  const threshold = trigger.threshold ?? 0;
  const val = reading.value;

  switch (trigger.operator) {
    case "gt":
      return val > threshold
        ? { crossed: true, reason: `Value ${val} crossed > ${threshold}` }
        : { crossed: false };
    case "gte":
      return val >= threshold
        ? { crossed: true, reason: `Value ${val} crossed >= ${threshold}` }
        : { crossed: false };
    case "lt":
      return val < threshold
        ? { crossed: true, reason: `Value ${val} crossed < ${threshold}` }
        : { crossed: false };
    case "lte":
      return val <= threshold
        ? { crossed: true, reason: `Value ${val} crossed <= ${threshold}` }
        : { crossed: false };
    case "increased": {
      const baseline = previous.baselineValue ?? val;
      const delta = val - baseline;
      return delta >= threshold
        ? { crossed: true, reason: `Value increased by ${delta} (from ${baseline} to ${val})` }
        : { crossed: false };
    }
  }
}

function crossesRearmThreshold(
  trigger: ConditionTrigger,
  reading: ConditionReading,
  previous: ConditionStateSnapshot,
): boolean {
  if (trigger.operator === "changed") {
    // Re-arms once the observed fingerprint returns to the settled/stable baseline or stays equal.
    const nextFp = reading.fingerprint ?? (reading.value !== null ? String(reading.value) : null);
    return nextFp !== null && nextFp === previous.lastFingerprint;
  }

  if (reading.value === null) return false;
  const rearm = resolveRearmThreshold(trigger);
  if (rearm === null) return false;
  const val = reading.value;

  switch (trigger.operator) {
    case "gt":
    case "gte":
      return val <= rearm;
    case "lt":
    case "lte":
      return val >= rearm;
    case "increased": {
      const baseline = previous.baselineValue ?? 0;
      return val - baseline <= rearm;
    }
  }
}

/**
 * Pure deterministic hysteresis state machine for `Condition` Routines:
 * - `uninitialized` -> captures initial baseline and enters `armed` WITHOUT firing (creation / wake).
 * - `armed` -> fires ONCE upon crossing threshold and enters `triggered`; stays `armed` otherwise.
 * - `triggered` -> suppresses repeated hits inside the hysteresis deadband and re-arms (`armed`)
 *   ONLY after crossing back across `rearmThreshold` (or built-in hysteresis defaults).
 */
export function evaluateConditionStep(
  trigger: ConditionTrigger,
  previous: ConditionStateSnapshot,
  reading: ConditionReading,
  now: number,
): ConditionEvaluationResult {
  // Unavailable probe (e.g. git timeout or failure): preserve prior state without firing or re-arming.
  if (reading.value === null && reading.fingerprint === null) {
    return {
      nextState: {
        ...previous,
        lastCheckedAt: now,
      },
      fired: false,
      rearmed: false,
    };
  }

  const fingerprint =
    reading.fingerprint ?? (reading.value !== null ? String(reading.value) : null);

  // 1. Creation / wake baseline capture: set initial Armed baseline without firing.
  if (previous.state === "uninitialized") {
    return {
      nextState: {
        state: "armed",
        baselineValue: reading.value,
        lastValue: reading.value,
        lastFingerprint: fingerprint,
        lastCheckedAt: now,
        triggeredAt: previous.triggeredAt,
        rearmedAt: now,
        consecutiveErrors: 0,
        lastError: null,
      },
      fired: false,
      rearmed: false,
    };
  }

  // 2. Armed: fire once if threshold is crossed.
  if (previous.state === "armed") {
    const check = crossesFireThreshold(trigger, reading, previous);
    if (check.crossed) {
      return {
        nextState: {
          state: "triggered",
          baselineValue: previous.baselineValue ?? reading.value,
          lastValue: reading.value,
          lastFingerprint: fingerprint,
          lastCheckedAt: now,
          triggeredAt: now,
          rearmedAt: previous.rearmedAt,
          consecutiveErrors: 0,
          lastError: null,
        },
        fired: true,
        rearmed: false,
        ...(check.reason !== undefined && { reason: check.reason }),
      };
    }

    return {
      nextState: {
        ...previous,
        state: "armed",
        lastValue: reading.value,
        lastFingerprint: fingerprint,
        lastCheckedAt: now,
        consecutiveErrors: 0,
        lastError: null,
      },
      fired: false,
      rearmed: false,
    };
  }

  // 3. Triggered: stay suppressed until crossing back across hysteresis re-arm threshold.
  if (crossesRearmThreshold(trigger, reading, previous)) {
    return {
      nextState: {
        state: "armed",
        baselineValue: reading.value,
        lastValue: reading.value,
        lastFingerprint: fingerprint,
        lastCheckedAt: now,
        triggeredAt: previous.triggeredAt,
        rearmedAt: now,
        consecutiveErrors: 0,
        lastError: null,
      },
      fired: false,
      rearmed: true,
    };
  }

  return {
    nextState: {
      ...previous,
      state: "triggered",
      lastValue: reading.value,
      lastFingerprint: fingerprint,
      lastCheckedAt: now,
      consecutiveErrors: 0,
      lastError: null,
    },
    fired: false,
    rearmed: false,
  };
}
