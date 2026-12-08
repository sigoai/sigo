import assert from "node:assert/strict";

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/** @typedef {{workers: number, retries: number, flaky: string[]}} PlaywrightSummary */

/** Extracts worker count, max project retries, and flaky test paths from a Playwright JSON report. */
export function summarizePlaywright(report) {
  const { config, suites, stats } = report ?? {};
  const workers = config?.metadata?.actualWorkers ?? config?.workers;
  assert.ok(isCount(workers), "Playwright report is missing a valid worker count");
  assert.ok(
    Array.isArray(config?.projects) &&
      config.projects.every((project) => isCount(project?.retries)),
    "Playwright report is missing valid project retry counts",
  );
  assert.ok(
    Array.isArray(suites) && isCount(stats?.flaky),
    "Playwright report is missing suites or flaky count",
  );

  const flaky = [];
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
        if (test?.status !== "flaky") continue;
        assert.equal(typeof test.projectName, "string", "Playwright test is missing projectName");
        flaky.push([test.projectName, ...ancestry, spec.title].filter(Boolean).join(" › "));
      }
    }
    for (const child of children) visit(child, ancestry);
  }

  for (const root of suites) visit(root, []);
  assert.equal(flaky.length, stats.flaky, "Playwright flaky test count disagrees with stats");
  return {
    workers,
    retries: Math.max(0, ...config.projects.map((project) => project.retries)),
    flaky,
  };
}
