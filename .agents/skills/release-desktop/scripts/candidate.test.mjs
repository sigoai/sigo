import assert from "node:assert/strict";

import { test } from "vitest";

import {
  candidateCommit,
  candidateRecord,
  candidateVersion,
  requireCommitChecks,
  shouldRetry,
} from "./candidate.mjs";

const commit = "a".repeat(40);
const newer = "b".repeat(40);
const noWait = async () => {};
const tags = (versions) => () =>
  versions.map((version) => ({ ref: `refs/tags/desktop-v${version}` }));

test("a candidate takes the version after the highest tag, published or not", () => {
  assert.equal(candidateVersion("", tags(["0.1.9", "0.1.32"])), "0.1.33");
  assert.equal(candidateVersion("0.2.0", tags(["0.1.32"])), "0.2.0");
  assert.throws(() => candidateVersion("0.1.32", tags(["0.1.32"])), /greater than 0\.1\.32/);
  assert.throws(() => candidateVersion("0.2", tags(["0.1.32"])), /stable X\.Y\.Z/);
  assert.throws(() => candidateVersion("", tags([])), /first Desktop release/);
});

/** `heads` is what `main` points to at each read; `runs` maps a commit to its macOS runs. */
function commits(heads, runs) {
  return (endpoint) => {
    if (endpoint === "git/ref/heads/main") {
      return { object: { sha: heads.length > 1 ? heads.shift() : heads[0] } };
    }
    const sha = /head_sha=([0-9a-f]{40})/.exec(endpoint)[1];
    return [{ workflow_runs: runs[sha] ?? [] }];
  };
}

test("a commit whose macOS checks run or passed is used as it is", async () => {
  for (const run of [
    { status: "in_progress", conclusion: null },
    { status: "completed", conclusion: "success" },
  ]) {
    const dispatch = () => assert.fail("dispatched");
    assert.equal(
      await candidateCommit(commits([commit], { [commit]: [run] }), dispatch, noWait),
      commit,
    );
  }
});

test("when main moves while the macOS run is created, the candidate follows the run", async () => {
  const runs = { [commit]: [{ status: "completed", conclusion: "failure" }] };
  const dispatch = () => {
    runs[newer] = [{ status: "queued", conclusion: null }];
  };
  assert.equal(await candidateCommit(commits([commit, newer], runs), dispatch, noWait), newer);
});

test("macOS checks that never start stop the candidate", async () => {
  await assert.rejects(
    candidateCommit(commits([commit], {}), () => {}, noWait),
    /did not start/,
  );
});

test("sealing waits for running checks and stops at a failed one", async () => {
  const running = { id: 5, status: "in_progress", conclusion: null, html_url: "macos" };
  const api = (states) => (endpoint) => {
    if (endpoint.startsWith("actions/runs/")) {
      return [{ jobs: [{ name: "ci-ok", conclusion: "success", html_url: "gate" }] }];
    }
    if (endpoint.includes("ci.yml")) return [{ workflow_runs: [{ id: 1 }] }];
    return [{ workflow_runs: [states.length > 1 ? states.shift() : states[0]] }];
  };
  const passed = { ...running, status: "completed", conclusion: "success" };
  const checks = await requireCommitChecks(commit, api([running, passed]), noWait);
  assert.equal(checks.macosUrl, "macos");
  const failed = { ...running, status: "completed", conclusion: "failure" };
  await assert.rejects(requireCommitChecks(commit, api([failed]), noWait), /unfit.*macos/);
  await assert.rejects(requireCommitChecks(commit, api([running]), noWait, 2), /did not finish/);
});

test("a record needs a passed idle gate or the reason for skipping it", () => {
  const input = {
    version: "0.1.33",
    commit,
    run: "1",
    package: { artifactId: "2", archiveSha256: "c".repeat(64), manifestSha256: "d".repeat(64) },
    idleGate: "success",
    idleException: "",
  };
  assert.equal(candidateRecord(input).idle.result, "passed");
  assert.deepEqual(
    candidateRecord({ ...input, idleGate: "skipped", idleException: " data loss " }).idle,
    { result: "skipped", reason: "data loss" },
  );
  assert.throws(() => candidateRecord({ ...input, idleGate: "skipped", idleException: " " }));
  assert.throws(() => candidateRecord({ ...input, idleGate: "failure", idleException: "reason" }));
  assert.throws(() =>
    candidateRecord({ ...input, package: { ...input.package, archiveSha256: "" } }),
  );
});

test("only a run whose every failed job lacked a machine is retried, three times at most", () => {
  const run = { conclusion: "failure", run_attempt: 1 };
  const jobs = [
    { id: 1, conclusion: "success" },
    { id: 2, conclusion: "failure" },
    { id: 3, conclusion: "failure" },
  ];
  const lost = [{ message: "The job was not acquired by Runner of type hosted" }];
  const failedTest = [{ message: "Process completed with exit code 1." }];
  assert.equal(
    shouldRetry(run, jobs, () => lost),
    true,
  );
  assert.equal(
    shouldRetry({ ...run, run_attempt: 3 }, jobs, () => lost),
    true,
  );
  assert.equal(
    shouldRetry({ ...run, run_attempt: 4 }, jobs, () => lost),
    false,
  );
  assert.equal(
    shouldRetry(run, jobs, (id) => (id === 2 ? lost : failedTest)),
    false,
  );
  assert.equal(
    shouldRetry(run, [jobs[0]], () => lost),
    false,
  );
  assert.equal(
    shouldRetry({ ...run, conclusion: "cancelled" }, jobs, () => lost),
    false,
  );
});
