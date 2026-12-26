import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, onTestFinished, test } from "vitest";

import {
  DEFAULT_CI_JOB_BUDGETS,
  formatCiSummaryMarkdown,
  resolveJobBudget,
  runCiSummary,
  summarizeCiJobs,
} from "./ci-summary.mjs";

function makeJob(name, durationSeconds, overrides = {}) {
  const start = Date.parse("2026-01-01T00:00:00Z");
  const end = start + durationSeconds * 1000;
  return {
    name,
    status: "completed",
    conclusion: "success",
    started_at: new Date(start).toISOString(),
    completed_at: new Date(end).toISOString(),
    ...overrides,
  };
}

test("resolveJobBudget matches exact names and longest-prefix matrix/reusable job names", () => {
  expect(resolveJobBudget("test-integration")).toBe(240);
  expect(resolveJobBudget("sigo-bin (ubuntu-24.04)")).toBe(240);
  expect(resolveJobBudget("cli-binary (macos-15)")).toBe(240);
  expect(resolveJobBudget("test-web (2)")).toBe(240);
  expect(resolveJobBudget("test-integration")).toBe(240);
  expect(resolveJobBudget("gallery-linux")).toBe(300);
  expect(resolveJobBudget("e2e (3)")).toBe(420);
  expect(resolveJobBudget("desktop / Desktop E2E")).toBe(480);
  expect(resolveJobBudget("e2e-real-core (7)")).toBe(720);
  expect(resolveJobBudget("static")).toBeNull();
  expect(resolveJobBudget("e2e-custom-job")).toBeNull();
});

test("summarizeCiJobs excludes ci-ok, skipped, and incomplete jobs", () => {
  const jobs = [
    makeJob("ci-ok", 10),
    makeJob("renderer-gpu", 0, { conclusion: "skipped" }),
    makeJob("clean-build", 0, { status: "in_progress", completed_at: null }),
    makeJob("test-integration", 265),
    makeJob("e2e (1)", 390),
    makeJob("e2e-real-core (2)", 745),
    makeJob("static", 55),
  ];

  const summary = summarizeCiJobs(jobs, DEFAULT_CI_JOB_BUDGETS);

  expect(summary.excludedCount).toBe(3);
  expect(summary.jobs.map((item) => item.name)).toEqual([
    "e2e-real-core (2)",
    "e2e (1)",
    "test-integration",
    "static",
  ]);
  expect(summary.criticalPathJob?.name).toBe("e2e-real-core (2)");
  expect(summary.criticalPathSeconds).toBe(745);
  expect(summary.totalSeconds).toBe(745 + 390 + 265 + 55);
  expect(summary.totalRunnerMinutes).toBe(24.3);

  expect(summary.overBudgetJobs.map((item) => item.name)).toEqual([
    "e2e-real-core (2)",
    "test-integration",
  ]);
  expect(summary.jobs[0]).toMatchObject({
    name: "e2e-real-core (2)",
    budgetSeconds: 720,
    overBudget: true,
    overBySeconds: 25,
    status: "OVER BUDGET",
  });
  expect(summary.jobs[1]).toMatchObject({
    name: "e2e (1)",
    budgetSeconds: 420,
    overBudget: false,
    overBySeconds: 0,
    status: "OK",
  });
  expect(summary.jobs[3]).toMatchObject({
    name: "static",
    budgetSeconds: null,
    overBudget: false,
    status: "OK",
  });
});

test("formatCiSummaryMarkdown produces a readable table with soft-budget highlights", () => {
  const summary = summarizeCiJobs([
    makeJob("test-integration", 250),
    makeJob("test-web (1)", 120),
    makeJob("static", 45),
  ]);
  const markdown = formatCiSummaryMarkdown(summary);

  expect(markdown).toContain("## CI Timing and Soft Budget Summary");
  expect(markdown).toContain("Critical path (longest job)**: `test-integration` (4m 10s, 250s)");
  expect(markdown).toContain("Total runner time**: 6.9 min (415s)");
  expect(markdown).toContain("1 OVER BUDGET (warning only; does not fail ci-ok)");
  expect(markdown).toContain(
    "| test-integration | success | 4m 10s (250s) | 4m 0s (240s) | **OVER BUDGET** (+10s) |",
  );
  expect(markdown).toContain("| test-web (1) | success | 2m 0s (120s) | 4m 0s (240s) | OK |");
  expect(markdown).toContain("| static | success | 45s (45s) | - | OK |");
});

test("formatCiSummaryMarkdown handles empty job lists cleanly", () => {
  const summary = summarizeCiJobs([makeJob("ci-ok", 5)]);
  expect(formatCiSummaryMarkdown(summary)).toContain("No completed jobs to summarize.");
});

test("runCiSummary paginates GitHub API jobs, writes GITHUB_STEP_SUMMARY, and prints stdout", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "sigo-ci-summary-"));
  onTestFinished(() => rmSync(tempDir, { recursive: true, force: true }));
  const summaryFile = join(tempDir, "summary.md");

  const page1Jobs = Array.from({ length: 100 }, (_, index) =>
    makeJob(`test-web (${index + 1})`, 60 + index),
  );
  const page2Jobs = [makeJob("test-integration", 300), makeJob("ci-ok", 10)];

  const requestedUrls = [];
  const fetchImpl = async (url, options) => {
    requestedUrls.push({ url, auth: options.headers.Authorization });
    const page = new URL(url).searchParams.get("page");
    if (page === "1") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ total_count: 102, jobs: page1Jobs }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ total_count: 102, jobs: page2Jobs }),
    };
  };

  const stdout = [];
  const stderr = [];
  const exitCode = await runCiSummary({
    env: {
      GITHUB_REPOSITORY: "sigoai/sigo",
      GITHUB_RUN_ID: "123456789",
      GITHUB_TOKEN: "test-ci-token",
      GITHUB_STEP_SUMMARY: summaryFile,
    },
    fetchImpl,
    out: (chunk) => stdout.push(chunk),
    err: (chunk) => stderr.push(chunk),
  });

  expect(exitCode).toBe(0);
  expect(stderr.join("")).toBe("");
  expect(requestedUrls).toHaveLength(2);
  expect(requestedUrls[0].url).toBe(
    "https://api.github.com/repos/sigoai/sigo/actions/runs/123456789/jobs?per_page=100&page=1",
  );
  expect(requestedUrls[1].url).toBe(
    "https://api.github.com/repos/sigoai/sigo/actions/runs/123456789/jobs?per_page=100&page=2",
  );
  expect(stdout.join("")).toContain("critical path test-integration (5m 0s)");
  expect(stdout.join("")).toContain("OVER BUDGET (+60s)");

  const writtenMarkdown = readFileSync(summaryFile, "utf8");
  expect(writtenMarkdown).toContain("## CI Timing and Soft Budget Summary");
  expect(writtenMarkdown).toContain(
    "| test-integration | success | 5m 0s (300s) | 4m 0s (240s) | **OVER BUDGET** (+60s) |",
  );
  expect(writtenMarkdown).not.toContain("| ci-ok |");
});

test("runCiSummary fails open with exit code 0 on missing env, HTTP errors, and network failures", async () => {
  const secretToken = "secret-ci-token-must-not-leak";

  const missingEnvErr = [];
  expect(
    await runCiSummary({
      env: {},
      out: () => {},
      err: (chunk) => missingEnvErr.push(chunk),
    }),
  ).toBe(0);
  expect(missingEnvErr.join("")).toContain("warning");

  const httpErr = [];
  expect(
    await runCiSummary({
      env: {
        GITHUB_REPOSITORY: "sigoai/sigo",
        GITHUB_RUN_ID: "999",
        GITHUB_TOKEN: secretToken,
      },
      fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }),
      out: () => {},
      err: (chunk) => httpErr.push(chunk),
    }),
  ).toBe(0);
  expect(httpErr.join("")).toContain("HTTP 403");
  expect(httpErr.join("")).not.toContain(secretToken);

  const networkErr = [];
  expect(
    await runCiSummary({
      env: {
        GITHUB_REPOSITORY: "sigoai/sigo",
        GITHUB_RUN_ID: "999",
        GITHUB_TOKEN: secretToken,
      },
      fetchImpl: async () => {
        throw new Error("socket hang up");
      },
      out: () => {},
      err: (chunk) => networkErr.push(chunk),
    }),
  ).toBe(0);
  expect(networkErr.join("")).toContain("socket hang up");
  expect(networkErr.join("")).not.toContain(secretToken);
});
