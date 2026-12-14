// Local diagnostics only. Callers opt in from development and measurement builds.
export type RelayPhase =
  | "carrier-connected"
  | "handshake-complete"
  | `first-snapshot:${string}`
  | "snapshot-painted"
  | `live:${string}`
  | "terminal-first-frame"
  | "terminal-control"
  | "prewarm:notification"
  | "resumed";

export interface RelayPhaseMark {
  readonly phase: RelayPhase;
  readonly at: number;
}

const empty: readonly RelayPhaseMark[] = [];
const phases = new Map<string, readonly RelayPhaseMark[]>();
const listeners = new Map<string, Set<() => void>>();
const maxEnvironments = 32;

export function markPhase(
  environmentId: string,
  phase: RelayPhase,
  at: number = performance.now(),
): void {
  const marks = getPhases(environmentId).filter((mark) => mark.phase !== phase);
  phases.delete(environmentId);
  phases.set(environmentId, [...marks, { phase, at }]);
  if (phases.size > maxEnvironments) {
    const oldest = phases.keys().next().value;
    if (oldest !== undefined) {
      phases.delete(oldest);
      for (const listener of listeners.get(oldest) ?? []) listener();
    }
  }
  for (const listener of listeners.get(environmentId) ?? []) listener();
}

export function getPhases(environmentId: string): readonly RelayPhaseMark[] {
  return phases.get(environmentId) ?? empty;
}

export function subscribePhases(environmentId: string, listener: () => void): () => void {
  const active = listeners.get(environmentId) ?? new Set();
  active.add(listener);
  listeners.set(environmentId, active);
  return () => {
    active.delete(listener);
    if (active.size === 0 && listeners.get(environmentId) === active)
      listeners.delete(environmentId);
  };
}

/** Each subscription measures its first snapshot and first confirmation of live data. */
export function measureTopic(
  environmentId: string,
  topic: string,
): {
  snapshot(): void;
  live(): void;
} {
  const snapshotPhase = `first-snapshot:${topic}` as const;
  const livePhase = `live:${topic}` as const;
  const resumed = getPhases(environmentId).some(({ phase }) => phase === livePhase);
  let hasSnapshot = false;
  let isLive = false;
  return {
    snapshot() {
      if (hasSnapshot) return;
      hasSnapshot = true;
      markPhase(environmentId, snapshotPhase);
    },
    live() {
      if (!hasSnapshot || isLive) return;
      isLive = true;
      markPhase(environmentId, livePhase);
      if (resumed) markPhase(environmentId, "resumed");
    },
  };
}
