/**
 * End-to-end key latency tracer (SIGO-176, SIGO-175 P0). React-free.
 *
 * Each keystroke gets a trace ID and records timestamps at fixed hops along the pipeline (named in
 * `LATENCY_POINTS`). All times use the renderer `performance.now()` timebase; cross-process timestamps are
 * converted from epoch-relative monotonic time by the caller. When disabled, `begin` returns undefined and all other
 * calls with undefined are no-ops, adding only a single branch on the hot path.
 */

/**
 * Trace points in pipeline order:
 * - `key`: keydown event occurred (DOM keydown `timeStamp`).
 * - `send`: the data channel worker sent the input record.
 * - `core`: the active core socket accepted the write on Host daemon. PTY receipt is independent.
 * - `echo`: first following output record reached the data channel worker (a proxy for echo).
 * - `paint`: first visible frame containing that output was submitted by the renderer.
 */
export const LATENCY_POINTS = ["key", "send", "core", "echo", "paint"] as const;
export type LatencyPoint = (typeof LATENCY_POINTS)[number];

/**
 * Hops between adjacent trace points. Local path has four hops; Relay path lacks core timestamps, so
 * `uplink` and `core` merge into `round-trip`. The sum of hops always equals total `key -> paint` latency.
 */
export const LATENCY_HOPS = {
  input: ["key", "send"],
  uplink: ["send", "core"],
  core: ["core", "echo"],
  "round-trip": ["send", "echo"],
  paint: ["echo", "paint"],
} as const satisfies Record<string, readonly [LatencyPoint, LatencyPoint]>;
export type LatencyHop = keyof typeof LATENCY_HOPS;

const LOCAL_HOPS: readonly LatencyHop[] = ["input", "uplink", "core", "paint"];
const RELAY_HOPS: readonly LatencyHop[] = ["input", "round-trip", "paint"];
const ALL_HOPS: readonly LatencyHop[] = ["input", "uplink", "core", "round-trip", "paint"];

export interface LatencySample {
  readonly id: number;
  /** The channel route. Older local Host daemons and Relay use round-trip when no core socket timestamp is available. */
  readonly path: "local" | "relay";
  readonly points: Readonly<Partial<Record<LatencyPoint, number>>>;
  readonly hops: Readonly<Partial<Record<LatencyHop, number>>>;
  readonly total: number;
}

export interface LatencyDistribution {
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
}

export interface LatencySummary {
  readonly count: number;
  readonly hops: Readonly<Partial<Record<LatencyHop, LatencyDistribution>>>;
  readonly total: LatencyDistribution;
  /** Max absolute value of `(sum of hops - total latency)` across samples (ms); acceptance requires <= 1ms. */
  readonly maxSumError: number;
}

export interface LatencyTracer {
  readonly enabled: boolean;
  /** Starts a keystroke trace; `scope` is the pane connection handling this input, used to attribute echoes. */
  begin(scope: object, key: number, local?: boolean): number | undefined;
  mark(trace: number | undefined, point: "send" | "echo", at: number): void;
  /** Input receipt arrived: `at` is when the core socket accepted the write, or undefined when unavailable (Relay path). */
  settleCore(trace: number | undefined, at: number | undefined): void;
  /** Input was not sent (lost control or request failed): drop this trace. */
  abandon(trace: number | undefined): void;
  /** Pane received output: attributes it to sent keystrokes still awaiting echo and returns their IDs for `painted` after drawing. */
  echo(scope: object, at: number): number[];
  painted(traces: readonly number[], at: number): void;
  samples(): readonly LatencySample[];
  summary(): LatencySummary;
  reset(): void;
}

interface OpenTrace {
  readonly id: number;
  readonly scope: object;
  readonly local: boolean | undefined;
  readonly points: Partial<Record<LatencyPoint, number>>;
  /** Input receipt arrived (whether or not a core timestamp was included). */
  coreSettled: boolean;
}

export function createLatencyTracer({
  enabled,
  capacity = 1000,
  timeoutMs = 5000,
}: {
  enabled: boolean;
  capacity?: number;
  /** Drop traces that have not completed this long after keydown so later output is not misattributed to them. */
  timeoutMs?: number;
}): LatencyTracer {
  let nextId = 1;
  const open = new Map<number, OpenTrace>();
  let completed: LatencySample[] = [];

  function expire(now: number) {
    for (const [id, trace] of open) {
      if (now - (trace.points.key ?? now) > timeoutMs) open.delete(id);
    }
  }

  function complete(trace: OpenTrace) {
    const { points } = trace;
    if (!trace.coreSettled || points.paint === undefined || points.key === undefined) return;
    open.delete(trace.id);
    const timed = points.core !== undefined;
    const path = (trace.local ?? timed) ? "local" : "relay";
    const hops: Partial<Record<LatencyHop, number>> = {};
    for (const hop of timed ? LOCAL_HOPS : RELAY_HOPS) {
      const [from, to] = LATENCY_HOPS[hop];
      const start = points[from];
      const end = points[to];
      if (start === undefined || end === undefined) return;
      hops[hop] = end - start;
    }
    completed.push({ id: trace.id, path, points, hops, total: points.paint - points.key });
    if (completed.length > capacity) completed = completed.slice(-capacity);
  }

  if (!enabled)
    return {
      enabled,
      begin: () => undefined,
      mark: () => undefined,
      settleCore: () => undefined,
      abandon: () => undefined,
      echo: () => [],
      painted: () => undefined,
      samples: () => [],
      summary: () => summarize([]),
      reset: () => undefined,
    };

  return {
    enabled,
    begin(scope, key, local) {
      expire(key);
      const id = nextId++;
      open.set(id, { id, scope, local, points: { key }, coreSettled: false });
      return id;
    },
    mark(trace, point, at) {
      const entry = trace === undefined ? undefined : open.get(trace);
      if (entry) entry.points[point] = at;
    },
    settleCore(trace, at) {
      const entry = trace === undefined ? undefined : open.get(trace);
      if (!entry) return;
      if (at !== undefined) entry.points.core = at;
      entry.coreSettled = true;
      complete(entry);
    },
    abandon(trace) {
      if (trace !== undefined) open.delete(trace);
    },
    echo(scope, at) {
      const waiting: number[] = [];
      for (const trace of open.values()) {
        if (trace.scope !== scope) continue;
        if (trace.points.send === undefined || trace.points.echo !== undefined) continue;
        trace.points.echo = at;
        waiting.push(trace.id);
      }
      return waiting;
    },
    painted(traces, at) {
      for (const id of traces) {
        const trace = open.get(id);
        if (!trace) continue;
        trace.points.paint = at;
        complete(trace);
      }
    },
    samples: () => completed,
    summary: () => summarize(completed),
    reset() {
      open.clear();
      completed = [];
    },
  };
}

/** Nearest-rank quantile: picks the ceil(n * q)-th element from a sorted array. */
function quantile(sorted: readonly number[], q: number) {
  return sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? 0;
}

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

function distribution(values: readonly number[]): LatencyDistribution {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: round(quantile(sorted, 0.5)),
    p95: round(quantile(sorted, 0.95)),
    p99: round(quantile(sorted, 0.99)),
  };
}

export function summarize(samples: readonly LatencySample[]): LatencySummary {
  const hops: Partial<Record<LatencyHop, LatencyDistribution>> = {};
  for (const hop of ALL_HOPS) {
    const values = samples.flatMap(({ hops: sample }) => sample[hop] ?? []);
    if (values.length) hops[hop] = distribution(values);
  }
  let maxSumError = 0;
  for (const sample of samples) {
    const sum = Object.values(sample.hops).reduce((total, value) => total + value, 0);
    maxSumError = Math.max(maxSumError, Math.abs(sum - sample.total));
  }
  return {
    count: samples.length,
    hops,
    total: distribution(samples.map(({ total }) => total)),
    maxSumError: Math.round(maxSumError * 1e6) / 1e6,
  };
}
