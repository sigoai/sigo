// Real-core skip guard: classifies Playwright skip reasons from a JSON report.
import assert from "node:assert/strict";

import { test } from "vitest";

import { PERF_LANE_SKIP } from "../tests/perf-lane.ts";
import { isCoreSkipReason, isStrayPerfSkipReason, summarizeSkips } from "./real-core-skips.mjs";

test("reasons that only ask for the isolated core count as core skips", () => {
  for (const reason of [
    "需要隔离的真实 hc",
    "需要隔离 core",
    "需要隔离测试用的 hc（SIGO_TEST_HC）。",
    "需要 SIGO_TEST_HC：PTY 字节与尺寸要真实 core",
    "需要真实隔离 PTY 和两个独立查看者。",
    "需要隔离 core 和对应平台",
    "需要隔离 core；桌面需要 Electron",
    "Requires SIGO_TEST_HC for real PTY bytes and dimensions.",
  ]) {
    assert.ok(isCoreSkipReason(reason), reason);
  }
});

test("reasons gated on other requirements or fixture-only cases stay allowed", () => {
  for (const reason of [
    "需要 Electron 图形会话和隔离 hc",
    "需要 macOS 和真实隔离 core",
    "需要 SIGO_TEST_HC 与 SIGO_TEST_WINDOW_CAPTURE（capture.swift）",
    "需要 SIGO_TEST_HC 与 SIGO_TEST_SCALE=1（耗时读数）",
    PERF_LANE_SKIP,
    "设 SIGO_TEST_THREE_CLIENTS=1 且安装 rodeo 时跑真实多端。",
    "只守协议夹具；真实 core 的地址由 hc 分配。",
    "真实 core 的探针不上报 Agent 状态，Inbox 里没有可标记的条目",
    "机器目标只在协议夹具里预置。",
    "Requires a graphical session for Electron.",
    "Requires a core with size control",
  ]) {
    assert.ok(!isCoreSkipReason(reason), reason);
  }
});

test("perf gates pass only with the perf lane's exact reason", () => {
  assert.ok(!isStrayPerfSkipReason(PERF_LANE_SKIP));
  assert.ok(!isStrayPerfSkipReason("需要 SIGO_TEST_HC 与 SIGO_TEST_SCALE=1（耗时读数）"));
  for (const reason of [
    "性能验收：需要 SIGO_TEST_PERF=1 与 SIGO_TEST_HC。",
    "Requires SIGO_TEST_PERF=1.",
    `${PERF_LANE_SKIP} | perf lane only`,
  ]) {
    assert.ok(isStrayPerfSkipReason(reason), reason);
  }
});

const report = (tests) => ({
  stats: {
    expected: 1,
    skipped: tests.filter((entry) => entry.status === "skipped").length,
  },
  suites: [{ title: "a.spec.ts", specs: [{ title: "case", tests }], suites: [] }],
});

test("summarizeSkips reads runtime skip annotations and flags missing-core skips", () => {
  const summary = summarizeSkips(
    report([
      { projectName: "web", status: "expected", annotations: [], results: [] },
      {
        projectName: "web",
        status: "skipped",
        annotations: [],
        results: [{ annotations: [{ type: "skip", description: "需要隔离 core" }] }],
      },
      {
        projectName: "web",
        status: "skipped",
        annotations: [{ type: "skip", description: "需要 Electron 图形会话和隔离 hc" }],
        results: [],
      },
    ]),
  );
  assert.equal(summary.skipped.length, 2);
  assert.deepEqual(
    summary.coreSkips.map(({ title, reason }) => [title, reason]),
    [["web › a.spec.ts › case", "需要隔离 core"]],
  );
  assert.deepEqual(summary.perfSkips, []);
});

test("summarizeSkips flags perf skips that bypass the perf lane", () => {
  const summary = summarizeSkips(
    report([
      { projectName: "web", status: "expected", annotations: [], results: [] },
      {
        projectName: "web",
        status: "skipped",
        annotations: [{ type: "skip", description: PERF_LANE_SKIP }],
        results: [],
      },
      {
        projectName: "web",
        status: "skipped",
        annotations: [{ type: "skip", description: "Requires SIGO_TEST_PERF=1." }],
        results: [],
      },
    ]),
  );
  assert.deepEqual(
    summary.perfSkips.map(({ reason }) => reason),
    ["Requires SIGO_TEST_PERF=1."],
  );
  assert.deepEqual(summary.coreSkips, []);
});

test("summarizeSkips rejects reports whose skipped count disagrees with stats", () => {
  const broken = report([{ projectName: "web", status: "skipped", annotations: [], results: [] }]);
  broken.stats.skipped = 0;
  assert.throws(() => summarizeSkips(broken), /disagrees/);
});
