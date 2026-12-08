// Latency sample distribution statistics: nearest-rank percentiles in milliseconds.

export type LatencySummary = {
  n: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
};

// Nearest-rank method: the ceil(q * n)-th (1-based) sorted sample, without interpolation, so the result is always an actual sample.
function nearestRank(sorted: readonly number[], q: number): number {
  const rank = Math.max(1, Math.ceil(q * sorted.length));
  const value = sorted[rank - 1];
  if (value === undefined) throw new Error("百分位越界");
  return value;
}

export function summarizeLatencies(latencies: readonly number[]): LatencySummary {
  if (latencies.length === 0) throw new Error("没有样本，无法统计");
  const sorted = latencies.toSorted((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    n: sorted.length,
    min: nearestRank(sorted, 0),
    max: nearestRank(sorted, 1),
    mean: total / sorted.length,
    p50: nearestRank(sorted, 0.5),
    p95: nearestRank(sorted, 0.95),
    p99: nearestRank(sorted, 0.99),
  };
}
