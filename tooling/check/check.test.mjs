// Quality-gate lock, recording, and decoupling tests (run against temporary git repos).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

import { afterEach, beforeEach, test } from "vitest";

import { checkLock, readRecord, runCheck } from "./check.mjs";
import { workingTree } from "./git.mjs";
import { summarizePlaywright } from "./playwright-summary.mjs";

let repo;
let lockFile;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "sigo-check-lock-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  lockFile = join(repo, ".git", "sigo-check", "run.lock");
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

const silent = () => {};

test("public check and check:full scripts do not depend on tooling/ticket", () => {
  const root = process.cwd();
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.doesNotMatch(pkg.scripts.check, /tooling\/ticket/);
  assert.doesNotMatch(pkg.scripts["check:full"], /tooling\/ticket/);

  const checkDir = resolve(root, "tooling/check");
  for (const file of readdirSync(checkDir)) {
    if (!file.endsWith(".mjs") || file.endsWith(".test.mjs")) continue;
    const content = readFileSync(join(checkDir, file), "utf8");
    assert.doesNotMatch(content, /tooling\/ticket|\.\.\/ticket\//, file);
  }
});

test("acquiring the lock writes current pid and releasing removes the lock file", () => {
  const release = checkLock(repo, { log: silent });
  assert.equal(readFileSync(lockFile, "utf8").trim(), String(process.pid));
  release();
  assert.equal(existsSync(lockFile), false);
});

test("queues while lock holder is alive and acquires once released", () => {
  const release = checkLock(repo, { log: silent });
  writeFileSync(lockFile, "424242\n");
  const waits = [];
  let holderAlive = true;
  const logged = [];
  const second = checkLock(repo, {
    alive: () => holderAlive,
    wait: (ms) => {
      waits.push(ms);
      if (waits.length === 2) holderAlive = false;
    },
    log: (holder) => logged.push(holder),
  });
  assert.equal(waits.length, 2);
  assert.deepEqual(logged, [424242]);
  assert.equal(readFileSync(lockFile, "utf8").trim(), String(process.pid));
  second();
  release();
});

test("takes over stale lock immediately when holder process has exited", () => {
  checkLock(repo, { log: silent });
  writeFileSync(lockFile, "424242\n");
  const release = checkLock(repo, {
    alive: () => false,
    wait: () => assert.fail("stale lock should not wait"),
    log: silent,
  });
  assert.equal(readFileSync(lockFile, "utf8").trim(), String(process.pid));
  release();
});

test("does not delete lock file on release if another process took it over", () => {
  const release = checkLock(repo, { log: silent });
  writeFileSync(lockFile, "424242\n");
  release();
  assert.equal(readFileSync(lockFile, "utf8").trim(), "424242");
});

test("full check records actual workers, max project retries, and flaky test paths", () => {
  const playwright = summarizePlaywright({
    config: {
      workers: 8,
      metadata: { actualWorkers: 1 },
      projects: [{ retries: 0 }, { retries: 2 }],
    },
    suites: [
      {
        title: "resize.spec.ts",
        suites: [
          {
            title: "grid",
            specs: [
              { title: "keeps old screen", tests: [{ projectName: "desktop", status: "flaky" }] },
              { title: "takeover", tests: [{ projectName: "web", status: "expected" }] },
            ],
          },
        ],
      },
    ],
    stats: { flaky: 1 },
  });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Sigo",
      "-c",
      "user.email=sigo@example.test",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "init test repo",
    ],
    { cwd: repo },
  );
  assert.equal(runCheck(repo, { run: () => ({ status: 0, playwright }) }), 0);
  assert.deepEqual(readRecord(repo, workingTree(repo)).playwright, {
    workers: 1,
    retries: 2,
    flaky: ["desktop › resize.spec.ts › grid › keeps old screen"],
  });
});

test("summarizePlaywright throws when flaky test count disagrees with stats", () => {
  assert.throws(
    () =>
      summarizePlaywright({
        config: { workers: 1, projects: [{ retries: 1 }] },
        suites: [],
        stats: { flaky: 1 },
      }),
    /flaky|不一致/,
  );
});
