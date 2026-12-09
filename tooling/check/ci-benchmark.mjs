import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify, stripVTControlCharacters } from "node:util";

import { z } from "zod";

const execute = promisify(execFile);
const defaultManifest = new URL("./ci-benchmark-samples.json", import.meta.url);

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const timestamp = z.iso.datetime({ offset: true });
const manifestSchema = z.object({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  samples: z
    .array(
      z.object({
        change: z.enum(["docs", "web", "server", "terminal", "desktop", "cross-package"]),
        headSha: sha.nullable(),
        baseSha: sha.nullable(),
        risk: z.enum(["docs", "ordinary", "high-risk"]),
        runs: z.array(
          z.object({
            id: z.int().positive(),
            attempt: z.int().positive(),
            event: z.enum(["pull_request", "push", "schedule", "workflow_dispatch"]),
            mode: z.enum(["docs", "required", "full", "planned"]),
            cache: z.enum(["cold", "warm", "uncontrolled"]),
            baseSha: sha.nullable().optional(),
            queuedAt: timestamp.optional(),
          }),
        ),
      }),
    )
    .min(1),
});
const runSchema = z.object({
  id: z.int(),
  run_attempt: z.int(),
  head_sha: sha,
  event: z.string(),
  created_at: timestamp,
  status: z.string(),
  html_url: z.url(),
});
const stepSchema = z.object({
  name: z.string(),
  started_at: timestamp.nullable(),
  completed_at: timestamp.nullable(),
  conclusion: z.string().nullable(),
});
const jobsSchema = z.array(
  stepSchema.extend({
    created_at: timestamp.nullish(),
    runner_id: z.int().nullable(),
    steps: z.array(stepSchema),
  }),
);

const failureConclusions = new Set(["failure", "timed_out", "action_required", "startup_failure"]);

function secondsBetween(start, finish) {
  if (!start || !finish) return null;
  const seconds = (Date.parse(finish) - Date.parse(start)) / 1000;
  return seconds >= 0 ? seconds : null;
}

function stepPhase(name) {
  if (/^(Post |Complete job$|Stop containers$)/.test(name)) return "overheadSeconds";
  if (
    /(?:upload|download)-artifact(?:@|\b)/i.test(name) ||
    /^(?:Restore|Save) Turbo task cache \(experiment\)$/.test(name)
  ) {
    return "transferSeconds";
  }
  if (
    /^(?:Set up job|Initialize containers|Install native build tools)$/.test(name) ||
    /(?:actions\/(?:checkout|cache|setup-)|\.\/\.github\/actions\/setup|rust-cache@|rust-toolchain@|playwright install|pnpm install)/i.test(
      name,
    )
  ) {
    return "setupSeconds";
  }
  return "executionSeconds";
}

function measureJob(job, cacheObservations) {
  const { name, conclusion, steps } = job;
  const runnerSeconds = secondsBetween(job.started_at, job.completed_at);
  const totals = { setupSeconds: 0, transferSeconds: 0, executionSeconds: 0 };
  for (const step of steps) {
    if (step.conclusion === "skipped") continue;
    const phase = stepPhase(step.name);
    if (phase === "overheadSeconds") continue;
    const duration = secondsBetween(step.started_at, step.completed_at);
    totals[phase] = duration === null || totals[phase] === null ? null : totals[phase] + duration;
  }
  const knownSeconds = Object.values(totals).reduce((sum, value) => sum + (value ?? 0), 0);
  return {
    name,
    conclusion,
    cacheObservations,
    queueSeconds: secondsBetween(job.created_at, job.started_at),
    runnerSeconds,
    ...totals,
    overheadSeconds:
      Object.values(totals).includes(null) || runnerSeconds === null
        ? null
        : Math.max(0, runnerSeconds - knownSeconds),
  };
}

function measureLogs(log, activeJobs) {
  const summaries = new Map();
  const checkouts = new Map();
  const pendingCheckouts = new Set();
  const jobNames = new Set(activeJobs.map((job) => job.name));
  const cacheObservations = {
    turboHits: 0,
    turboTasks: 0,
    dependencyRestores: 0,
    turboArchiveRestores: 0,
  };
  if (!log) return { checkedOutSha: null, cacheObservations: null };
  for (const line of log.split("\n")) {
    const match = /^([^\t]+)\t([^\t]+)\t\S+\s(.*)$/.exec(stripVTControlCharacters(line));
    if (!match) continue;
    const [, job, step, message] = match;
    if (!jobNames.has(job)) continue;

    if (
      (step.startsWith("Run actions/checkout@") || step === "UNKNOWN STEP") &&
      !checkouts.has(job)
    ) {
      if (pendingCheckouts.delete(job) && sha.safeParse(message.trim()).success) {
        checkouts.set(job, message.trim());
      } else if (message.endsWith("git log -1 --format=%H")) {
        pendingCheckouts.add(job);
      }
    }
    const counts = /^\s*Cached:\s+(\d+) cached,\s+(\d+) total\s*$/.exec(message);
    const restoredKey = /^Cache restored from key:\s+(\S+)/.exec(message)?.[1];
    if (!counts && !restoredKey) continue;
    const summary = summaries.get(job) ?? { ...cacheObservations };
    if (counts) {
      summary.turboHits += Number(counts[1]);
      summary.turboTasks += Number(counts[2]);
    }
    if (restoredKey) {
      const metric = restoredKey.startsWith("sigo-ci-test-")
        ? "turboArchiveRestores"
        : "dependencyRestores";
      summary[metric]++;
    }
    summaries.set(job, summary);
  }
  const cachedJobs = Object.fromEntries(summaries);
  for (const summary of summaries.values()) {
    cacheObservations.turboHits += summary.turboHits;
    cacheObservations.turboTasks += summary.turboTasks;
    cacheObservations.dependencyRestores += summary.dependencyRestores;
    cacheObservations.turboArchiveRestores += summary.turboArchiveRestores;
  }
  return {
    checkedOutSha: checkouts.get("plan") ?? checkouts.values().next().value ?? null,
    cacheObservations,
    cachedJobs,
  };
}

function measureRun(sample, observation, data) {
  const run = runSchema.parse(data.run);
  const jobs = jobsSchema.parse(data.jobs);
  const { headSha, baseSha, change, risk } = sample;
  const { id, attempt, event, mode, cache, queuedAt } = observation;
  if (
    run.id !== id ||
    run.run_attempt !== attempt ||
    run.head_sha !== headSha ||
    run.event !== event
  ) {
    throw new Error(
      `Run ${id}/attempts/${attempt} did not match the manifest's run, SHA and event`,
    );
  }
  if (run.status !== "completed") throw new Error(`Run ${id}/attempts/${attempt} is still pending`);
  if (attempt > 1 && !queuedAt) {
    throw new Error(`Run ${id}/attempts/${attempt} requires its own queuedAt timestamp`);
  }
  const start = queuedAt ?? run.created_at;
  const gate = jobs.find((job) => job.name === "ci-ok");
  const gateFinish = gate?.completed_at;
  const activeJobs = jobs.filter(
    (job) =>
      job.runner_id !== null &&
      job.conclusion !== "skipped" &&
      !/^(?:release(?: \/|$)|nightly-report$|verification-shadow$)/.test(job.name) &&
      (!gateFinish ||
        !job.created_at ||
        Date.parse(job.created_at) < Date.parse(gateFinish) ||
        job === gate),
  );
  const failures = activeJobs.flatMap((job) => {
    const failedSteps = job.steps.filter((step) => failureConclusions.has(step.conclusion));
    return failedSteps.length > 0
      ? failedSteps.map((step) => step.completed_at ?? job.completed_at)
      : failureConclusions.has(job.conclusion)
        ? [job.completed_at]
        : [];
  });
  const failureTimes = failures
    .map((finish) => secondsBetween(start, finish))
    .filter((time) => time !== null);
  const { checkedOutSha, cacheObservations, cachedJobs } = measureLogs(data.log, activeJobs);
  const jobMetrics = activeJobs.map((job) => measureJob(job, cachedJobs?.[job.name] ?? null));
  const runnerSeconds = jobMetrics.map((job) => job.runnerSeconds);
  const runnerMinutes = runnerSeconds.includes(null)
    ? null
    : runnerSeconds.reduce((sum, seconds) => sum + seconds, 0) / 60;
  const roundedRunnerMinutesEstimate = runnerSeconds.includes(null)
    ? null
    : runnerSeconds.reduce((sum, seconds) => sum + Math.ceil(seconds / 60), 0);
  return {
    id,
    attempt,
    headSha,
    baseSha: observation.baseSha === undefined ? baseSha : observation.baseSha,
    change,
    risk,
    event,
    mode,
    cache,
    url: `${run.html_url}/attempts/${attempt}`,
    queuedAt: start,
    gateCompletedAt: gateFinish ?? null,
    gateConclusion: gate?.conclusion ?? null,
    gateSeconds: secondsBetween(start, gateFinish),
    firstFailureSeconds: failureTimes.length > 0 ? Math.min(...failureTimes) : null,
    checkedOutSha,
    cacheObservations,
    runnerMinutes,
    roundedRunnerMinutesEstimate,
    jobs: jobMetrics,
  };
}

function summarizeRuns(runs) {
  const groups = new Map();
  for (const run of runs) {
    const { risk, event, mode, cache } = run;
    const key = JSON.stringify([risk, event, mode, cache]);
    const group = groups.get(key) ?? { risk, event, mode, cache, runs: [] };
    group.runs.push(run);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ risk, event, mode, cache, runs: groupRuns }) => {
    const successful = groupRuns
      .filter((run) => run.gateConclusion === "success" && run.gateSeconds !== null)
      .map((run) => run.gateSeconds)
      .sort((a, b) => a - b);
    const n = successful.length;
    return {
      risk,
      event,
      mode,
      cache,
      samples: groupRuns.length,
      successfulGates: n,
      p50Seconds: successful[Math.ceil(n * 0.5) - 1] ?? null,
      p95Seconds: n >= 20 ? successful[Math.ceil(n * 0.95) - 1] : null,
    };
  });
}

export async function measureBenchmark(input, getRun) {
  const { repo, samples } = manifestSchema.parse(input);
  const runs = [];
  const seen = new Set();
  for (const sample of samples) {
    for (const observation of sample.runs) {
      const identity = `${observation.id}/attempts/${observation.attempt}`;
      if (seen.has(identity)) throw new Error(`Duplicate run ${identity}`);
      seen.add(identity);
      runs.push(measureRun(sample, observation, await getRun(repo, observation)));
    }
  }
  return { repo, samples, runs, cohorts: summarizeRuns(runs) };
}

async function gh(...args) {
  const { stdout } = await execute("gh", args, { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  return stdout;
}

async function readGitHubRun(repo, { id, attempt }) {
  const endpoint = `repos/${repo}/actions/runs/${id}/attempts/${attempt}`;
  const [run, jobs, log] = await Promise.all([
    gh("api", endpoint),
    gh("api", "--paginate", "--slurp", `${endpoint}/jobs?per_page=100`),
    gh("run", "view", String(id), "--repo", repo, "--attempt", String(attempt), "--log").catch(
      () => {
        console.error(`Logs unavailable for run ${id}/attempts/${attempt}`);
        return null;
      },
    ),
  ]);
  const pages = z.array(z.object({ jobs: z.array(z.unknown()) })).parse(JSON.parse(jobs));
  return { run: JSON.parse(run), jobs: pages.flatMap((page) => page.jobs), log };
}

if (import.meta.main) {
  try {
    if (process.argv.length > 3)
      throw new Error("Usage: node tooling/check/ci-benchmark.mjs [manifest.json]");
    const manifest = JSON.parse(await readFile(process.argv[2] ?? defaultManifest, "utf8"));
    const report = await measureBenchmark(manifest, readGitHubRun);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
