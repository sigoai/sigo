// Steps of .github/workflows/desktop-candidate.yml that decide something (ADR-0106).
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import {
  commitChecks,
  compareVersions,
  githubApi,
  nextPatch,
  repository,
  stableVersion,
  taggedVersions,
  workflowRuns,
} from "./preflight.mjs";

const MAX_ATTEMPTS = 4;
const NO_RUNNER = "not acquired by Runner";
const SHA256 = /^[0-9a-f]{64}$/;

/** The version of a new candidate: the one after the highest tag, or a greater one on request. */
export function candidateVersion(requested, api = githubApi) {
  const [highest] = taggedVersions(api);
  if (!requested) {
    if (!highest) throw new Error("Specify a version for the first Desktop release.");
    return nextPatch(highest);
  }
  if (!stableVersion.test(requested) || requested === "0.0.0") {
    throw new Error("Specify a stable X.Y.Z version greater than 0.0.0.");
  }
  if (highest && compareVersions(requested, highest) <= 0) {
    throw new Error(`New Desktop versions must be greater than ${highest}.`);
  }
  return requested;
}

const mainHead = (api) => api("git/ref/heads/main").object.sha;

/**
 * The commit of a new candidate: `main` as it is now, with a macOS run of its own. Commits land on
 * `main` while the run is being created, so the commit that the run got is the one that counts.
 */
export async function candidateCommit(api, dispatchMacos, wait = delay) {
  const usable = (commit) =>
    workflowRuns(api, "macos.yml", `branch=main&head_sha=${commit}`).some(
      (run) => run.status !== "completed" || run.conclusion === "success",
    );
  const before = mainHead(api);
  if (usable(before)) return before;
  dispatchMacos();
  const seen = new Set([before]);
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await wait(5_000);
    seen.add(mainHead(api));
    const commit = [...seen].find(usable);
    if (commit) return commit;
  }
  throw new Error("The macOS checks of the candidate did not start.");
}

/** Waits until the checks of the commit are green. A failed one makes the candidate unfit. */
export async function requireCommitChecks(commit, api, wait = delay, polls = 120) {
  for (let poll = 0; ; poll += 1) {
    const checks = commitChecks(commit, api);
    if (checks.state === "ready") return checks;
    const run = checks.state === "waiting-for-ci" ? checks.ci : checks.macos;
    if (run?.status === "completed") {
      throw new Error(`The candidate is unfit, a check of ${commit} failed: ${run.html_url}`);
    }
    if (poll === polls) throw new Error(`The checks of ${commit} did not finish: ${checks.state}.`);
    await wait(30_000);
  }
}

/** What a tag needs to publish this candidate, and what was not proven about it. */
export function candidateRecord({ version, commit, run, package: files, idleGate, idleException }) {
  for (const digest of [files.archiveSha256, files.manifestSha256]) {
    if (!SHA256.test(digest)) throw new Error("The candidate record needs both package digests.");
  }
  const reason = idleException.trim();
  if (idleGate !== "success" && !(idleGate === "skipped" && reason)) {
    throw new Error(`The idle gate did not pass (${idleGate}), and no exception was requested.`);
  }
  return {
    version,
    commit,
    run,
    createdAt: new Date().toISOString(),
    package: files,
    idle:
      idleGate === "success"
        ? { result: "passed", measured: "automation build of the same commit" }
        : { result: "skipped", reason },
  };
}

/** Whether every failed job of a run only lacked a hosted machine. A failed test is never retried. */
export function shouldRetry(run, jobs, annotations) {
  if (run.conclusion !== "failure" || run.run_attempt >= MAX_ATTEMPTS) return false;
  const failed = jobs.filter(({ conclusion }) =>
    ["failure", "timed_out", "cancelled"].includes(conclusion),
  );
  return (
    failed.length > 0 &&
    failed.every(({ id }) => annotations(id).some(({ message }) => message.includes(NO_RUNNER)))
  );
}

const annotationsOf = (id) => githubApi(`check-runs/${id}/annotations`);
const gh = (...args) => execFileSync("gh", args, { stdio: "inherit" });

async function main([command, argument]) {
  const env = process.env;
  if (command === "plan") {
    const version = candidateVersion(argument);
    const commit = await candidateCommit(githubApi, () =>
      gh("workflow", "run", "macos.yml", "--repo", repository, "--ref", "main"),
    );
    appendFileSync(env.GITHUB_OUTPUT, `version=${version}\ncommit=${commit}\n`);
    console.log(`Candidate ${version} from ${commit}`);
  } else if (command === "seal") {
    const checks = await requireCommitChecks(env.COMMIT, githubApi);
    const record = candidateRecord({
      version: env.VERSION,
      commit: env.COMMIT,
      run: env.GITHUB_RUN_ID,
      package: {
        artifactId: env.ARTIFACT_ID,
        archiveSha256: env.ARCHIVE_SHA256,
        manifestSha256: env.MANIFEST_SHA256,
      },
      idleGate: env.IDLE_GATE,
      idleException: env.IDLE_EXCEPTION ?? "",
    });
    const json = `${JSON.stringify({ ...record, ciUrl: checks.ciUrl, macosUrl: checks.macosUrl }, null, 2)}\n`;
    writeFileSync(argument, json);
    process.stdout.write(json);
  } else if (command === "retry" && /^[0-9]+$/.test(argument ?? "")) {
    const run = githubApi(`actions/runs/${argument}`);
    const jobs = githubApi(`actions/runs/${argument}/jobs?per_page=100`, true).flatMap(
      (page) => page.jobs,
    );
    if (!shouldRetry(run, jobs, annotationsOf)) return console.log("Nothing to retry.");
    gh("run", "rerun", argument, "--repo", repository, "--failed");
  } else {
    throw new Error("Usage: node candidate.mjs plan [X.Y.Z] | seal <file> | retry <run-id>");
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
