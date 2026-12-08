import { describe, expect, it } from "vitest";

import { createLatencyTracer } from "./latency-trace.ts";

// Expected values are hand-calculated literals: key at 100ms, leaves renderer at 101.5, enters core at 103, echo at 108, painted at 116.
describe("按键延迟追踪", () => {
  it("本机路径：一次按键给出四跳耗时，四跳之和等于端到端总延迟", () => {
    const tracer = createLatencyTracer({ enabled: true });
    const pane = {};
    const trace = tracer.begin(pane, 100);
    tracer.mark(trace, "send", 101.5);
    tracer.settleCore(trace, 103);
    const waiting = tracer.echo(pane, 108);
    tracer.painted(waiting, 116);

    const [sample] = tracer.samples();
    expect(sample?.path).toBe("local");
    expect(sample?.hops).toEqual({ input: 1.5, uplink: 1.5, core: 5, paint: 8 });
    expect(sample?.total).toBe(16);
  });

  it("回显先于输入回执到达：等拿到 core 时间戳后才算完成", () => {
    const tracer = createLatencyTracer({ enabled: true });
    const pane = {};
    const trace = tracer.begin(pane, 0);
    tracer.mark(trace, "send", 1);
    tracer.painted(tracer.echo(pane, 6), 10);
    expect(tracer.samples()).toHaveLength(0);
    tracer.settleCore(trace, 2);
    expect(tracer.samples()[0]?.hops).toEqual({ input: 1, uplink: 1, core: 4, paint: 4 });
  });

  it("中继路径拿不到 core 时间戳：只给往返一跳，总延迟照记", () => {
    const tracer = createLatencyTracer({ enabled: true });
    const pane = {};
    const trace = tracer.begin(pane, 10);
    tracer.mark(trace, "send", 12);
    tracer.settleCore(trace, undefined);
    tracer.painted(tracer.echo(pane, 60), 70);
    const [sample] = tracer.samples();
    expect(sample?.path).toBe("relay");
    expect(sample?.hops).toEqual({ input: 2, "round-trip": 48, paint: 10 });
    expect(sample?.total).toBe(60);
  });

  it("回显只归给已经送出、还没等到回显的按键，别的窗格的输出不算", () => {
    const tracer = createLatencyTracer({ enabled: true });
    const left = {};
    const right = {};
    const first = tracer.begin(left, 0);
    tracer.mark(first, "send", 1);
    const queued = tracer.begin(left, 2);
    expect(tracer.echo(right, 3)).toEqual([]);
    expect(tracer.echo(left, 4)).toEqual([first]);
    // The second echo must no longer be attributed to the first keystroke.
    tracer.mark(queued, "send", 5);
    expect(tracer.echo(left, 7)).toEqual([queued]);
  });

  it("没送出的按键被放弃，不留在统计里", () => {
    const tracer = createLatencyTracer({ enabled: true });
    const pane = {};
    const trace = tracer.begin(pane, 0);
    tracer.abandon(trace);
    tracer.mark(trace, "send", 1);
    expect(tracer.echo(pane, 2)).toEqual([]);
    expect(tracer.samples()).toHaveLength(0);
  });

  it("关闭开关时不分配追踪 ID，各个点位都是空操作", () => {
    const tracer = createLatencyTracer({ enabled: false });
    const pane = {};
    const trace = tracer.begin(pane, 0);
    expect(trace).toBeUndefined();
    tracer.mark(trace, "send", 1);
    expect(tracer.echo(pane, 2)).toEqual([]);
    expect(tracer.samples()).toHaveLength(0);
  });

  it("分布按最近的样本给 p50 / p95 / p99，并报告各跳之和与总延迟的最大误差", () => {
    const tracer = createLatencyTracer({ enabled: true });
    const pane = {};
    // 100 keystrokes: paint hop is 1..100ms in sequence, all other hops are 1ms.
    for (let index = 1; index <= 100; index += 1) {
      const start = index * 1000;
      const trace = tracer.begin(pane, start);
      tracer.mark(trace, "send", start + 1);
      tracer.settleCore(trace, start + 2);
      tracer.painted(tracer.echo(pane, start + 3), start + 3 + index);
    }
    const summary = tracer.summary();
    expect(summary.count).toBe(100);
    expect(summary.hops.paint).toEqual({ count: 100, p50: 50, p95: 95, p99: 99 });
    expect(summary.hops.input).toEqual({ count: 100, p50: 1, p95: 1, p99: 1 });
    expect(summary.total).toEqual({ count: 100, p50: 53, p95: 98, p99: 102 });
    expect(summary.maxSumError).toBe(0);
  });

  it("只保留最近 capacity 个样本", () => {
    const tracer = createLatencyTracer({ enabled: true, capacity: 3 });
    const pane = {};
    for (let index = 0; index < 5; index += 1) {
      const trace = tracer.begin(pane, index * 10);
      tracer.mark(trace, "send", index * 10 + 1);
      tracer.settleCore(trace, index * 10 + 2);
      tracer.painted(tracer.echo(pane, index * 10 + 3), index * 10 + 4);
    }
    expect(tracer.samples().map(({ points }) => points.key)).toEqual([20, 30, 40]);
    tracer.reset();
    expect(tracer.samples()).toHaveLength(0);
  });

  it("超时没等到回显的按键被丢掉，不让后来的输出误归给它", () => {
    const tracer = createLatencyTracer({ enabled: true, timeoutMs: 1000 });
    const pane = {};
    const stale = tracer.begin(pane, 0);
    tracer.mark(stale, "send", 1);
    const fresh = tracer.begin(pane, 5000);
    tracer.mark(fresh, "send", 5001);
    expect(tracer.echo(pane, 5005)).toEqual([fresh]);
  });
});
