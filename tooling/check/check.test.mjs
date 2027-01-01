// Quality-gate lock and stage order tests (run against temporary git repos).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { afterEach, beforeEach, test } from "vitest";

import { checkLock, runCheck } from "./check.mjs";

let repo;
let lockFile;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "sigo-check-lock-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  lockFile = join(repo, ".git", "sigo-check", "run.lock");
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

const silent = () => {};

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

test("full check stops at the first stage that fails and releases the lock", () => {
  const ran = [];
  const stages = (failing) => ({
    quick: () => {
      ran.push("quick");
      return failing === "quick" ? 2 : 0;
    },
    script: (_cwd, name) => {
      ran.push(name);
      return failing === name ? 3 : 0;
    },
  });
  assert.equal(runCheck(repo, stages()), 0);
  assert.deepEqual(ran.splice(0), ["quick", "build:e2e", "test:e2e", "test:gallery"]);
  assert.equal(runCheck(repo, stages("quick")), 2);
  assert.deepEqual(ran.splice(0), ["quick"]);
  assert.equal(runCheck(repo, stages("test:e2e")), 3);
  assert.deepEqual(ran, ["quick", "build:e2e", "test:e2e"]);
  assert.equal(existsSync(lockFile), false);
});
