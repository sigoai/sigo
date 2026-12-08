import { describe, expect, it } from "vitest";

import { summarizeLatencies } from "./stats.ts";

describe("summarizeLatencies", () => {
  it("按最近秩给出 p50/p95/p99", () => {
    // 1..100 ms: nearest-rank p50=50, p95=95, p99=99
    const latencies = Array.from({ length: 100 }, (_, i) => i + 1);
    const summary = summarizeLatencies(latencies);
    expect(summary).toMatchObject({ n: 100, p50: 50, p95: 95, p99: 99, min: 1, max: 100 });
    expect(summary.mean).toBeCloseTo(50.5);
  });
});
