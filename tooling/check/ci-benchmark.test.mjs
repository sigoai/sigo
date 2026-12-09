import { expect, test } from "vitest";

import { measureBenchmark } from "./ci-benchmark.mjs";

const headSha = "a".repeat(40);
const baseSha = "b".repeat(40);
const timestamp = (seconds) => new Date(Date.UTC(2026, 11, 9, 0, 0, seconds)).toISOString();
const sample = {
  change: "web",
  headSha,
  baseSha,
  risk: "ordinary",
  runs: [{ id: 14, attempt: 1, event: "pull_request", mode: "required", cache: "uncontrolled" }],
};

function step(name, start, finish, conclusion = "success") {
  return { name, started_at: timestamp(start), completed_at: timestamp(finish), conclusion };
}

function job(name, created, start, finish, steps, conclusion = "success") {
  return {
    name,
    created_at: timestamp(created),
    started_at: timestamp(start),
    completed_at: timestamp(finish),
    conclusion,
    runner_id: 1,
    steps,
  };
}

test("reports gate latency from workflow creation and runner time through the gate", async () => {
  const { runs, cohorts } = await measureBenchmark(
    { repo: "sigoai/sigo", samples: [sample] },
    async () => ({
      run: {
        id: 14,
        run_attempt: 1,
        head_sha: headSha,
        event: "pull_request",
        created_at: timestamp(0),
        status: "completed",
        html_url: "https://github.com/sigoai/sigo/actions/runs/14",
      },
      jobs: [
        job("test", 18, 25, 85, [
          step("Run ./.github/actions/setup", 25, 40),
          step("Run actions/download-artifact@v4", 40, 45),
          step("Restore Turbo task cache (experiment)", 45, 49),
          step("Run pnpm test:unit:run", 49, 79),
          step("Save Turbo task cache (experiment)", 79, 83),
        ]),
        job("ci-ok", 85, 90, 95, [step("Require every planned job to succeed", 91, 94)]),
        job("release / production", 95, 99, 105, []),
        job(
          "verification-shadow",
          86,
          87,
          92,
          [step("Report planner coverage", 88, 91, "failure")],
          "failure",
        ),
      ],
      log: ``,
    }),
  );
  expect(runs[0]).toMatchObject({
    gateSeconds: 95,
    gateConclusion: "success",
    firstFailureSeconds: null,
    runnerMinutes: 65 / 60,
    roundedRunnerMinutesEstimate: 2,
    jobs: [
      {
        name: "test",
        queueSeconds: 7,
        setupSeconds: 15,
        transferSeconds: 13,
        executionSeconds: 30,
        overheadSeconds: 2,
      },
      { name: "ci-ok", queueSeconds: 5 },
    ],
  });
  expect(cohorts).toEqual([
    {
      risk: "ordinary",
      event: "pull_request",
      mode: "required",
      cache: "uncontrolled",
      samples: 1,
      successfulGates: 1,
      p50Seconds: 95,
      p95Seconds: null,
    },
  ]);
});

test("separates a high-risk failure and reports observed cache work from job logs", async () => {
  const { runs, cohorts } = await measureBenchmark(
    {
      repo: "sigoai/sigo",
      samples: [
        {
          ...sample,
          risk: "high-risk",
          runs: [{ ...sample.runs[0], event: "workflow_dispatch", mode: "full" }],
        },
      ],
    },
    async () => ({
      run: {
        id: 14,
        run_attempt: 1,
        head_sha: headSha,
        event: "workflow_dispatch",
        created_at: timestamp(0),
        status: "completed",
        html_url: "https://github.com/sigoai/sigo/actions/runs/14",
      },
      jobs: [
        job("test", 18, 25, 85, [step("Run pnpm test:unit:run", 45, 64, "failure")], "failure"),
        job(
          "ci-ok",
          85,
          90,
          95,
          [step("Require every planned job to succeed", 91, 94, "failure")],
          "failure",
        ),
      ],
      log: [
        `test\tRun actions/checkout@v4\t${timestamp(29)} [command]/usr/bin/git log -1 --format=%H`,
        `test\tRun actions/checkout@v4\t${timestamp(29)} ${headSha}`,
        `test\tRun ./.github/actions/setup\t${timestamp(38)} Cache restored from key: node-cache-key`,
        `test\tRestore Turbo task cache (experiment)\t${timestamp(40)} Cache restored from key: sigo-ci-test-v1-Linux-X64-${baseSha}`,
        `test\tRun pnpm test:unit:run\t${timestamp(64)}  Cached:   4 cached, 10 total`,
        `test\tRun pnpm test:unit:run\t${timestamp(64)}  Cached:   1 cached, 5 total`,
        `release / production\tRun pnpm build\t${timestamp(100)} Cached: 9 cached, 9 total`,
      ].join("\n"),
    }),
  );
  expect(runs[0]).toMatchObject({
    gateConclusion: "failure",
    gateSeconds: 95,
    firstFailureSeconds: 64,
    checkedOutSha: headSha,
    cacheObservations: {
      turboHits: 5,
      turboTasks: 15,
      dependencyRestores: 1,
      turboArchiveRestores: 1,
    },
    jobs: [
      { cacheObservations: { dependencyRestores: 1, turboArchiveRestores: 1 } },
      { cacheObservations: null },
    ],
  });
  expect(cohorts[0]).toMatchObject({
    risk: "high-risk",
    samples: 1,
    successfulGates: 0,
    p50Seconds: null,
    p95Seconds: null,
  });
});

test("rejects a rerun without its own queued time instead of counting elapsed time from attempt one", async () => {
  const observation = { ...sample.runs[0], attempt: 2 };
  await expect(
    measureBenchmark(
      { repo: "sigoai/sigo", samples: [{ ...sample, runs: [observation] }] },
      async () => ({
        run: {
          id: 14,
          run_attempt: 2,
          head_sha: headSha,
          event: "pull_request",
          created_at: timestamp(0),
          status: "completed",
          html_url: "https://github.com/sigoai/sigo/actions/runs/14",
        },
        jobs: [],
        log: null,
      }),
    ),
  ).rejects.toThrow("requires its own queuedAt timestamp");
});

test("reports nearest-rank percentiles for repeated observations in the same cache condition", async () => {
  const observations = Array.from({ length: 21 }, (_, index) => ({
    ...sample.runs[0],
    id: index + 1,
    cache: index === 20 ? "cold" : "warm",
  }));
  const { cohorts } = await measureBenchmark(
    { repo: "sigoai/sigo", samples: [{ ...sample, runs: observations }] },
    async (_repo, { id, attempt, event }) => ({
      run: {
        id,
        run_attempt: attempt,
        head_sha: headSha,
        event,
        created_at: timestamp(0),
        status: "completed",
        html_url: `https://github.com/sigoai/sigo/actions/runs/${id}`,
      },
      jobs: [job("ci-ok", 0, 0, 60 + id, [])],
      log: null,
    }),
  );
  expect(cohorts).toMatchObject([
    { cache: "warm", samples: 20, successfulGates: 20, p50Seconds: 70, p95Seconds: 79 },
    { cache: "cold", samples: 1, successfulGates: 1, p50Seconds: 81, p95Seconds: null },
  ]);
});
