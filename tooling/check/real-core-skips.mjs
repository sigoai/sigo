#!/usr/bin/env node
// Guards the CI real-core Playwright run (SIGO-343): with SIGO_TEST_HC set, no test may skip for a
// missing isolated core. Skips gated on other requirements (Electron, macOS, extra SIGO_TEST_* switches)
// and fixture-only cases stay allowed and are listed in the log. Per-frame and latency budgets live in the
// perf lane (tooling/tests/perf-lane.ts): a perf skip passes only with that lane's exact reason.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { PERF_LANE_SKIP } from "../tests/perf-lane.ts";

// A skip reason states a requirement ...
const REQUIREMENT = /^\s*(需要|requires?\b)/i;
// ... on the isolated core ...
const CORE = /SIGO_TEST_HC|\bhc\b|core|PTY/i;
// ... and no other gate that the real-core job leaves unset on purpose.
const OTHER_GATE =
  /SIGO_TEST_(?!HC\b)[A-Z_]+|Electron|图形会话|graphical|macOS|darwin|rodeo|Herdr App|Vim|Chromium|WebKit|size[ _]control/i;

/**
 * Returns true when any clause of the skip reason only asks for the isolated core that SIGO_TEST_HC
 * provides; a core-only clause next to a desktop-only clause still fails a Web run.
 */
export function isCoreSkipReason(reason) {
  return reason
    .split(/[；;|]/)
    .some((clause) => REQUIREMENT.test(clause) && CORE.test(clause) && !OTHER_GATE.test(clause));
}

// A skip that mentions the perf switch or lane but is worded differently is an unmanaged perf gate.
const PERF = /SIGO_TEST_PERF|perf lane|性能/i;

/** Returns true when the skip reason gates on performance without using the perf lane's exact reason. */
export function isStrayPerfSkipReason(reason) {
  return reason.split(" | ").some((clause) => clause !== PERF_LANE_SKIP && PERF.test(clause));
}

/**
 * @typedef {{title: string, reason: string}} SkippedTest
 * @typedef {{expected: number, skipped: SkippedTest[], coreSkips: SkippedTest[], perfSkips: SkippedTest[]}} SkipSummary
 */

/** Lists skipped tests with their reasons and the subset that skipped for a missing core. */
export function summarizeSkips(report) {
  const { suites, stats } = report ?? {};
  assert.ok(Array.isArray(suites), "Playwright report is missing suites");
  assert.ok(
    Number.isSafeInteger(stats?.expected) && Number.isSafeInteger(stats?.skipped),
    "Playwright report is missing expected/skipped counts",
  );

  /** @type {SkippedTest[]} */
  const skipped = [];
  function visit(suite, parents) {
    const { title, specs = [], suites: children = [] } = suite ?? {};
    assert.ok(
      typeof title === "string" && Array.isArray(specs) && Array.isArray(children),
      "Invalid Playwright suite shape",
    );
    const ancestry = [...parents, title];
    for (const spec of specs) {
      assert.ok(
        typeof spec?.title === "string" && Array.isArray(spec?.tests),
        "Invalid Playwright spec shape",
      );
      for (const test of spec.tests) {
        if (test?.status !== "skipped") continue;
        const annotations = [
          ...(test.annotations ?? []),
          ...(test.results ?? []).flatMap((result) => result?.annotations ?? []),
        ];
        const reasons = [
          ...new Set(
            annotations
              .filter((annotation) => annotation?.type === "skip")
              .map((annotation) => annotation.description ?? ""),
          ),
        ];
        const title = [test.projectName, ...ancestry, spec.title].filter(Boolean).join(" › ");
        skipped.push({ title, reason: reasons.join(" | ") || "(no reason)" });
      }
    }
    for (const child of children) visit(child, ancestry);
  }

  for (const root of suites) visit(root, []);
  assert.equal(skipped.length, stats.skipped, "Skipped test count disagrees with stats");
  const coreSkips = skipped.filter(({ reason }) => isCoreSkipReason(reason));
  const perfSkips = skipped.filter(({ reason }) => isStrayPerfSkipReason(reason));
  return { expected: stats.expected, skipped, coreSkips, perfSkips };
}

function main(paths) {
  assert.ok(paths.length > 0, "Usage: real-core-skips.mjs <playwright-report.json>...");
  let failed = false;
  for (const path of paths) {
    const { expected, skipped, coreSkips, perfSkips } = summarizeSkips(
      JSON.parse(readFileSync(path, "utf8")),
    );
    const counts = new Map();
    for (const { reason } of skipped) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    process.stdout.write(`${path}: ${expected} passed, ${skipped.length} skipped\n`);
    for (const [reason, count] of [...counts].sort((a, b) => b[1] - a[1])) {
      process.stdout.write(`  ${String(count).padStart(4)}  ${reason}\n`);
    }
    if (expected === 0) {
      process.stderr.write(`::error::${path}: no test ran against the real core\n`);
      failed = true;
    }
    for (const { title, reason } of coreSkips) {
      process.stderr.write(
        `::error::Skipped for a missing core with SIGO_TEST_HC set: ${title} (${reason})\n`,
      );
      failed = true;
    }
    for (const { title, reason } of perfSkips) {
      process.stderr.write(
        `::error::Perf gate outside the perf lane (use PERF_LANE_SKIP from tooling/tests/perf-lane.ts): ${title} (${reason})\n`,
      );
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
