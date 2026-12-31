#!/usr/bin/env node
// Fail-open CI timing and soft-budget summary reporter for ci-ok.
import { appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const DEFAULT_API_URL = "https://api.github.com";
const DEFAULT_PER_PAGE = 100;
const MAX_PAGES = 20;
const DEFAULT_TIMEOUT_MS = 15_000;
const EXCLUDED_JOB_PREFIXES = ["ci-ok"];
const PREFIX_BOUNDARY_RE = /^[\s(/:]/;

export const DEFAULT_CI_JOB_BUDGETS = Object.freeze({
  "rust-lint": 360,
  "rust-test": 360,
  macos: 900,
  "sigo-bin": 240,
  "cli-binary": 240,
  "test-web": 240,
  "test-integration": 240,
  "test-server": 240,
  "gallery-linux": 300,
  e2e: 420,
  desktop: 480,
  "e2e-real-core": 720,
});

function matchesPrefix(name, prefix) {
  if (name === prefix) return true;
  if (!name.startsWith(prefix)) return false;
  return PREFIX_BOUNDARY_RE.test(name.slice(prefix.length));
}

function isExcludedJobName(name) {
  return EXCLUDED_JOB_PREFIXES.some((prefix) => matchesPrefix(name, prefix));
}

export function resolveJobBudget(jobName, budgets = DEFAULT_CI_JOB_BUDGETS) {
  if (!budgets || typeof jobName !== "string" || jobName.length === 0) return null;
  if (Object.hasOwn(budgets, jobName) && typeof budgets[jobName] === "number") {
    return budgets[jobName];
  }
  const sortedPrefixes = Object.entries(budgets)
    .filter(([, limit]) => typeof limit === "number" && Number.isFinite(limit) && limit >= 0)
    .sort(([a], [b]) => b.length - a.length);
  for (const [prefix, limit] of sortedPrefixes) {
    if (matchesPrefix(jobName, prefix)) return limit;
  }
  return null;
}

export function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}m ${remainder}s`;
}

function escapeMarkdownCell(value) {
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function summarizeCiJobs(jobs, budgets = DEFAULT_CI_JOB_BUDGETS) {
  const input = Array.isArray(jobs) ? jobs : [];
  const entries = [];
  let excludedCount = 0;

  for (const job of input) {
    if (!job || typeof job.name !== "string" || job.name.trim().length === 0) {
      excludedCount += 1;
      continue;
    }
    const name = job.name.trim();
    if (
      isExcludedJobName(name) ||
      job.conclusion === "skipped" ||
      job.status === "skipped" ||
      (job.status && job.status !== "completed")
    ) {
      excludedCount += 1;
      continue;
    }
    const startedMs = Date.parse(job.started_at ?? "");
    const completedMs = Date.parse(job.completed_at ?? "");
    if (!Number.isFinite(startedMs) || !Number.isFinite(completedMs)) {
      excludedCount += 1;
      continue;
    }
    const durationSeconds = Math.max(0, Math.round((completedMs - startedMs) / 1000));
    const budgetSeconds = resolveJobBudget(name, budgets);
    const overBudget = budgetSeconds !== null && durationSeconds > budgetSeconds;
    const overBySeconds = overBudget ? durationSeconds - budgetSeconds : 0;
    entries.push({
      name,
      conclusion: typeof job.conclusion === "string" && job.conclusion ? job.conclusion : "unknown",
      durationSeconds,
      budgetSeconds,
      overBudget,
      overBySeconds,
      status: overBudget ? "OVER BUDGET" : "OK",
    });
  }

  entries.sort((a, b) => {
    if (b.durationSeconds !== a.durationSeconds) return b.durationSeconds - a.durationSeconds;
    return a.name.localeCompare(b.name);
  });

  const criticalPathJob = entries[0] ?? null;
  const criticalPathSeconds = criticalPathJob?.durationSeconds ?? 0;
  const totalSeconds = entries.reduce((sum, item) => sum + item.durationSeconds, 0);
  const totalRunnerMinutes = Number((totalSeconds / 60).toFixed(1));
  const overBudgetJobs = entries.filter((item) => item.overBudget);

  return {
    jobs: entries,
    excludedCount,
    criticalPathJob,
    criticalPathSeconds,
    totalSeconds,
    totalRunnerMinutes,
    overBudgetJobs,
  };
}

export function formatCiSummaryMarkdown(summary) {
  const lines = ["## CI Timing and Soft Budget Summary", ""];
  if (!summary || !Array.isArray(summary.jobs) || summary.jobs.length === 0) {
    lines.push("No completed jobs to summarize.", "");
    return lines.join("\n");
  }

  const criticalLabel = summary.criticalPathJob
    ? `\`${summary.criticalPathJob.name}\` (${formatDuration(summary.criticalPathSeconds)}, ${summary.criticalPathSeconds}s)`
    : "none";
  const alertLine =
    summary.overBudgetJobs.length === 0
      ? "0 (all budgeted jobs within target)"
      : `${summary.overBudgetJobs.length} OVER BUDGET (warning only; does not fail ci-ok)`;

  lines.push(
    `- **Completed jobs**: ${summary.jobs.length}`,
    `- **Critical path (longest job)**: ${criticalLabel}`,
    `- **Total runner time**: ${summary.totalRunnerMinutes.toFixed(1)} min (${summary.totalSeconds}s)`,
    `- **Soft budget alerts**: ${alertLine}`,
    "",
    "| Job | Conclusion | Duration | Soft Budget | Status |",
    "| --- | --- | ---: | ---: | --- |",
  );

  for (const job of summary.jobs) {
    const durationText = `${formatDuration(job.durationSeconds)} (${job.durationSeconds}s)`;
    const budgetText =
      job.budgetSeconds === null
        ? "-"
        : `${formatDuration(job.budgetSeconds)} (${job.budgetSeconds}s)`;
    const statusText = job.overBudget ? `**OVER BUDGET** (+${job.overBySeconds}s)` : "OK";
    lines.push(
      `| ${escapeMarkdownCell(job.name)} | ${escapeMarkdownCell(job.conclusion)} | ${durationText} | ${budgetText} | ${statusText} |`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

export function formatCiSummaryText(summary) {
  if (!summary || !Array.isArray(summary.jobs) || summary.jobs.length === 0) {
    return "CI timing summary: no completed jobs to summarize.\n";
  }
  const lines = [
    `CI timing summary: ${summary.jobs.length} completed job(s), critical path ${summary.criticalPathJob.name} (${formatDuration(summary.criticalPathSeconds)}), total ${summary.totalRunnerMinutes.toFixed(1)} runner-min, over budget ${summary.overBudgetJobs.length}.`,
  ];
  for (const job of summary.jobs) {
    const budget = job.budgetSeconds === null ? "-" : `${job.budgetSeconds}s`;
    const status = job.overBudget ? `OVER BUDGET (+${job.overBySeconds}s)` : "OK";
    lines.push(
      `  ${job.durationSeconds}s (${formatDuration(job.durationSeconds)}) | budget ${budget} | ${status} | ${job.name} [${job.conclusion}]`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function fetchRunJobs({
  apiUrl = DEFAULT_API_URL,
  repository,
  runId,
  token,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!repository || !/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new Error("Missing or invalid GITHUB_REPOSITORY");
  }
  if (!runId || !/^\d+$/.test(String(runId))) {
    throw new Error("Missing or invalid GITHUB_RUN_ID");
  }
  if (!token) {
    throw new Error("Missing GITHUB_TOKEN");
  }

  const baseUrl = apiUrl.replace(/\/+$/, "");
  const allJobs = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = `${baseUrl}/repos/${repository}/actions/runs/${runId}/jobs?per_page=${DEFAULT_PER_PAGE}&page=${page}`;
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "sigo-ci-summary",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`GitHub Actions API returned HTTP ${response.status} on page ${page}`);
    }
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.jobs)) {
      throw new Error("GitHub Actions API returned an unexpected jobs payload");
    }
    allJobs.push(...payload.jobs);
    const totalCount = typeof payload.total_count === "number" ? payload.total_count : null;
    if (
      payload.jobs.length < DEFAULT_PER_PAGE ||
      (totalCount !== null && allJobs.length >= totalCount)
    ) {
      break;
    }
  }

  return allJobs;
}

export async function runCiSummary({
  env = process.env,
  fetchImpl = fetch,
  budgets = DEFAULT_CI_JOB_BUDGETS,
  out = (text) => process.stdout.write(text),
  err = (text) => process.stderr.write(text),
  appendSummary = appendFileSync,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  try {
    const jobs = await fetchRunJobs({
      apiUrl: env.GITHUB_API_URL || DEFAULT_API_URL,
      repository: env.GITHUB_REPOSITORY,
      runId: env.GITHUB_RUN_ID,
      token: env.GITHUB_TOKEN,
      fetchImpl,
      timeoutMs,
    });
    const summary = summarizeCiJobs(jobs, budgets);
    out(formatCiSummaryText(summary));
    if (env.GITHUB_STEP_SUMMARY) {
      try {
        appendSummary(env.GITHUB_STEP_SUMMARY, `${formatCiSummaryMarkdown(summary)}\n`, "utf8");
      } catch (writeError) {
        const message = writeError instanceof Error ? writeError.message : String(writeError);
        err(`ci-summary: warning: failed to write GITHUB_STEP_SUMMARY (${message})\n`);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    err(`ci-summary: warning: unable to publish CI timing summary (${message})\n`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await runCiSummary();
}
