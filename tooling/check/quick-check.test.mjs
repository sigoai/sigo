import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { test } from "vitest";

import { checkProof, quickCheckProof, readQuickRecord } from "./check.mjs";
import { workingTree } from "./git.mjs";
import { quickCheckSteps, runQuickCheck } from "./quick-check.mjs";

test("quick check acquires and releases shared lock even when failing", () => {
  const calls = [];
  const result = runQuickCheck("/test", {
    held: false,
    lock: () => {
      calls.push("lock");
      return () => calls.push("release");
    },
    run: () => {
      calls.push("check");
      return 1;
    },
  });
  assert.equal(result, 1);
  assert.deepEqual(calls, ["lock", "check", "release"]);
});

test("quick check skips acquiring lock when outer check already holds it", () => {
  assert.equal(
    runQuickCheck("/test", {
      held: true,
      lock: () => {
        throw new Error("should not acquire lock recursively");
      },
      run: () => 0,
    }),
    0,
  );
});

test("two quick-check processes serialize on the shared lock", async () => {
  const root = mkdtempSync(join(tmpdir(), "sigo-quick-check-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    const log = join(root, "calls.log");
    const script = `import { appendFileSync } from "node:fs";
import { checkLock } from ${JSON.stringify(new URL("./check.mjs", import.meta.url).href)};
import { runQuickCheck } from ${JSON.stringify(new URL("./quick-check.mjs", import.meta.url).href)};
const [cwd, log, id] = process.argv.slice(1);
// Poll the lock every 10 ms instead of sleeping the production 2 s interval: this asserts mutual exclusion, not retry backoff.
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
const lock = (dir) => checkLock(dir, { wait: pause, log: () => {} });
process.exitCode = runQuickCheck(cwd, { held: false, lock, run() {
  appendFileSync(log, id + ":start\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  appendFileSync(log, id + ":end\\n");
  return 0;
} });`;
    const run = (id) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, root, log, id]);
        child.on("error", reject);
        child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
      });
    await Promise.all([run("a"), run("b")]);
    const lines = readFileSync(log, "utf8").trim().split("\n");
    assert.equal(lines[0].replace(":start", ""), lines[1].replace(":end", ""));
    assert.equal(lines[2].replace(":start", ""), lines[3].replace(":end", ""));
    assert.notEqual(lines[0], lines[2]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function initGitRepo() {
  const root = mkdtempSync(join(tmpdir(), "sigo-quick-proof-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  execFileSync("git", ["config", "user.name", "test"], { cwd: root });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: root });
  writeFileSync(join(root, "README.md"), "hello\n");
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: root });
  return root;
}

test("passing quick check records quick proof by tree hash without counting as full check:full proof", () => {
  const root = initGitRepo();
  try {
    const tree = workingTree(root);
    assert.equal(runQuickCheck(root, { held: false, run: () => 0 }), 0);
    const record = readQuickRecord(root, tree);
    assert.equal(record?.ok, true);
    assert.equal(record?.tree, tree);
    assert.equal(quickCheckProof(root).ok, true);
    assert.equal(checkProof(root).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("failing quick check records failure and skips recording when working tree drifts", () => {
  const root = initGitRepo();
  try {
    const tree = workingTree(root);
    assert.equal(
      runQuickCheck(root, {
        held: false,
        run: (cwd) => {
          writeFileSync(join(cwd, "drifted.txt"), "x\n");
          return 0;
        },
      }),
      0,
    );
    assert.equal(readQuickRecord(root, tree), null);

    rmSync(join(root, "drifted.txt"));
    assert.equal(runQuickCheck(root, { held: false, run: () => 1 }), 1);
    assert.equal(readQuickRecord(root, tree)?.ok, false);
    assert.equal(quickCheckProof(root).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("quick check step list names real root and package scripts once", () => {
  const root = new URL("../..", import.meta.url);
  const rootScripts = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).scripts;
  const mobileScripts = JSON.parse(
    readFileSync(new URL("apps/mobile/package.json", root), "utf8"),
  ).scripts;
  const steps = quickCheckSteps(process.cwd());
  const names = steps.map((step) => step.name);
  assert.equal(new Set(names).size, names.length, `duplicate step names: ${names.join(", ")}`);
  for (const step of steps) {
    if (step.script) assert.ok(rootScripts[step.script], `missing root script ${step.script}`);
    if (step.packageScript) assert.ok(mobileScripts[step.packageScript[1]], step.name);
    assert.ok(
      step.affected === "scoped" || step.affected === null || step.affected instanceof RegExp,
      `${step.name} must declare how check:affected treats it`,
    );
  }
  // proto:gen runs once, before the steps that read generated code.
  assert.deepEqual(
    names.filter((name) => name.startsWith("proto:")),
    ["proto:gen", "proto:lint", "proto:breaking"],
  );
  assert.equal(names[0], "proto:gen");
  // Covered by the tooling Vitest project, so the quick gate does not run them standalone.
  assert.deepEqual(
    steps.filter((step) => step.quick === false).map((step) => step.name),
    ["terms:check"],
  );
  assert.deepEqual(
    steps.filter((step) => step.unit).map((step) => step.name),
    [
      "proto:gen",
      "tokens:check",
      "connectors:check",
      "design:check",
      "email:check",
      "static:build",
      "db:check",
      "mobile:bundle:check",
      "test:unit",
    ],
  );
});
