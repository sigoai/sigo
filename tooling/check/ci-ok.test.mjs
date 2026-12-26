import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, onTestFinished, test } from "vitest";

const gate = fileURLToPath(new URL("./ci-ok.mjs", import.meta.url));
const candidate = "a".repeat(40);
const jobs = ["static", "test-discovery", "test-web"];

function replay({
  selected = jobs,
  updates = {},
  recorded = [1, 2],
  extraProofs = [],
  sha = candidate,
} = {}) {
  const proofs = mkdtempSync(join(tmpdir(), "sigo-ci-ok-"));
  onTestFinished(() => rmSync(proofs, { recursive: true, force: true }));
  for (const shard of recorded) {
    const path = join(proofs, `ci-shard-test-web-${shard}`);
    mkdirSync(path);
    writeFileSync(join(path, "sha"), `${sha}\n`);
  }
  for (const [job, shard] of extraProofs) {
    const path = join(proofs, `ci-shard-${job}-${shard}`);
    mkdirSync(path);
    writeFileSync(join(path, "sha"), `${sha}\n`);
  }
  const results = {
    plan: { result: "success" },
    static: { result: "success" },
    "test-discovery": { result: "success" },
    "test-web": { result: "success" },
    ...updates,
  };
  return spawnSync(process.execPath, [gate], {
    env: {
      ...process.env,
      GITHUB_SHA: candidate,
      PLANNED_JOBS: JSON.stringify(selected),
      CI_WEB_SHARDS: "2",
      CI_SHARD_PROOFS: proofs,
      CI_RESULTS: JSON.stringify(results),
    },
    encoding: "utf8",
  });
}

test("passes a scoped run when each selected job and both Web shards succeed", () => {
  const result = replay();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

test.each(["failure", "skipped", "cancelled", undefined])(
  "blocks a selected job with a %s result",
  (result) => {
    const run = replay({ updates: { "test-discovery": result && { result } } });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`test-discovery: ${result ?? "missing"}, expected success`);
  },
);

test("blocks a missing shard even if the aggregate matrix result is successful", () => {
  const result = replay({ recorded: [1] });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("test-web/2: missing success proof");
});

test("blocks a shard proof from another candidate", () => {
  const result = replay({ sha: "b".repeat(40) });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("test-web/1: success proof has the wrong SHA");
});

test("rejects a plan that omits the static check", () => {
  const result = replay({ selected: [] });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("plan must include static");
});

test("blocks a failed planner before reading its outputs", () => {
  const result = replay({ selected: undefined, updates: { plan: { result: "failure" } } });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("plan: failure, expected success");
});

test("blocks the nightly gate when its clean build is skipped", () => {
  const result = replay({
    selected: [...jobs, "clean-build"],
    updates: { "clean-build": { result: "skipped" } },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("clean-build: skipped, expected success");
});

test("requires sigo-bin platform proofs matching selected binary consumers", () => {
  const macDesktop = replay({
    selected: ["static", "sigo-bin", "desktop"],
    recorded: [],
    extraProofs: [["sigo-bin", "macos-15"]],
    updates: {
      "test-discovery": { result: "skipped" },
      "test-web": { result: "skipped" },
      "sigo-bin": { result: "success" },
      desktop: { result: "success" },
    },
  });
  expect(macDesktop.stderr).toBe("");
  expect(macDesktop.status).toBe(0);

  const missingMacProof = replay({
    selected: ["static", "sigo-bin", "cli-binary", "desktop"],
    recorded: [],
    extraProofs: [["sigo-bin", "ubuntu-24.04"]],
    updates: {
      "test-discovery": { result: "skipped" },
      "test-web": { result: "skipped" },
      "sigo-bin": { result: "success" },
      "cli-binary": { result: "success" },
      desktop: { result: "success" },
    },
  });
  expect(missingMacProof.status).toBe(1);
  expect(missingMacProof.stderr).toContain("sigo-bin/macos-15: missing success proof");

  const omittedSigoBin = replay({
    selected: ["static", "desktop"],
    recorded: [],
    updates: {
      "test-discovery": { result: "skipped" },
      "test-web": { result: "skipped" },
      desktop: { result: "success" },
    },
  });
  expect(omittedSigoBin.status).toBe(1);
  expect(omittedSigoBin.stderr).toContain("plan must include sigo-bin");
});

test("requires all 5 e2e shards and all 7 e2e-real-core shards when selected", () => {
  const allProofs = [
    ["sigo-bin", "ubuntu-24.04"],
    ["sigo-bin", "macos-15"],
    ...[1, 2, 3, 4, 5].map((shard) => ["e2e", shard]),
    ...[1, 2, 3, 4, 5, 6, 7].map((shard) => ["e2e-real-core", shard]),
  ];
  const fullPass = replay({
    selected: ["static", "sigo-bin", "e2e", "e2e-real-core"],
    recorded: [],
    extraProofs: allProofs,
    updates: {
      "test-discovery": { result: "skipped" },
      "test-web": { result: "skipped" },
      "sigo-bin": { result: "success" },
      e2e: { result: "success" },
      "e2e-real-core": { result: "success" },
    },
  });
  expect(fullPass.stderr).toBe("");
  expect(fullPass.status).toBe(0);

  const missingSeventh = replay({
    selected: ["static", "sigo-bin", "e2e", "e2e-real-core"],
    recorded: [],
    extraProofs: allProofs.filter(([job, shard]) => !(job === "e2e-real-core" && shard === 7)),
    updates: {
      "test-discovery": { result: "skipped" },
      "test-web": { result: "skipped" },
      "sigo-bin": { result: "success" },
      e2e: { result: "success" },
      "e2e-real-core": { result: "success" },
    },
  });
  expect(missingSeventh.status).toBe(1);
  expect(missingSeventh.stderr).toContain("e2e-real-core/7: missing success proof");
});
