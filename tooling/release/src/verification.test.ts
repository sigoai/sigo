import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, it } from "vitest";

const planner = fileURLToPath(new URL("../../check/plan-official-release.mjs", import.meta.url));
const proofs = fileURLToPath(new URL("../../check/official-release-shards.mjs", import.meta.url));
const token = "a".repeat(64);
let directory: string;
let production: string;
let relay: string;
let copy: string;

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: "pipe" }).trim();
}

function write(path: string, text: string) {
  const file = join(directory, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function commit(message: string) {
  git("add", "--", "apps");
  git("commit", "-qm", message);
  return git("rev-parse", "HEAD");
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "sigo-release-verify-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "tests@example.com");
  git("config", "user.name", "Sigo tests");
  git("config", "commit.gpgsign", "false");
  write("apps/relay/package.json", '{ "name": "@sigo/relay-worker" }');
  write("apps/web/package.json", '{ "name": "@sigo/web" }');
  write("apps/relay/src/main.ts", 'export const version = "before";');
  write("apps/web/src/copy.ts", 'export const label = "First";');
  production = commit("Production baseline");
  write("apps/relay/src/main.ts", 'export const version = "after";');
  relay = commit("Relay change");
  write("apps/web/src/copy.ts", 'export const label = "Second";');
  copy = commit("Web copy");
  git("update-ref", "refs/remotes/origin/main", copy);
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function plan(sha: string, status: string, base: string | null) {
  return spawnSync(process.execPath, [planner], {
    cwd: directory,
    env: {
      ...process.env,
      GITHUB_OUTPUT: join(directory, "outputs"),
      RELEASE_SHA: sha,
      RELEASE_BASELINE: JSON.stringify({ status, sha: base, token }),
    },
    encoding: "utf8",
  });
}

it("keeps real-Core verification after a failed Relay candidate followed by Web copy", () => {
  const failedRelay = plan(relay, "verified", production);
  expect(failedRelay).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(failedRelay.stdout).jobs).toContain("e2e-real-core");

  const later = plan(copy, "verified", production);
  expect(later).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(later.stdout)).toMatchObject({
    base: production,
    candidate: copy,
    files: ["apps/relay/src/main.ts", "apps/web/src/copy.ts"],
    checks: { "e2e-real-core": { reasons: ["apps/relay/src/main.ts"] } },
  });

  const onlyCopy = plan(copy, "verified", relay);
  expect(onlyCopy).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(onlyCopy.stdout).jobs).not.toContain("e2e-real-core");
});

it("selects every Official Service release suite for unrecorded or empty production", () => {
  for (const [status, sha] of [
    ["reconcile", production],
    ["empty", null],
  ] as const) {
    const result = plan(copy, status, sha);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({ base: null, candidate: copy });
  }
  const outputs = readFileSync(join(directory, "outputs"), "utf8");
  expect(outputs.match(/^checks=\["e2e","e2e-real-core","renderer-gpu"\]$/gmu)).toHaveLength(2);
});

it("rejects candidates outside main and candidates older than active production", () => {
  const older = plan(production, "verified", copy);
  expect(older.status).toBe(1);
  expect(older.stderr).toContain("The active production SHA is not an ancestor");

  write("apps/web/src/copy.ts", 'export const label = "Outside main";');
  const outside = plan(commit("Other branch"), "verified", production);
  expect(outside.status).toBe(1);
  expect(outside.stderr).toContain("The candidate is not on main");
});

it("requires every planned shard to prove success for the exact candidate and attempt", () => {
  const release = plan(copy, "verified", production);
  expect(release).toMatchObject({ status: 0, stderr: "" });
  const value = readFileSync(join(directory, "outputs"), "utf8")
    .split("\n")[0]
    ?.replace(/^plan=/u, "");
  const check = (attempt: string) =>
    spawnSync(process.execPath, [proofs], {
      cwd: directory,
      env: {
        ...process.env,
        RELEASE_PLAN: value,
        RELEASE_SHARD_PROOFS: directory,
        GITHUB_RUN_ATTEMPT: attempt,
      },
      encoding: "utf8",
    });

  for (const shard of [1, 2, 3]) write(`ci-shard-release-1-e2e-${shard}/sha`, copy);
  for (const shard of [1, 2, 3, 4]) write(`ci-shard-release-1-e2e-real-core-${shard}/sha`, copy);
  expect(check("1").status).toBe(1);
  write("ci-shard-release-1-e2e-real-core-5/sha", relay);
  const wrong = check("1");
  expect(wrong.status).toBe(1);
  expect(wrong.stderr).toContain("Release shard e2e-real-core/5 did not verify");
  write("ci-shard-release-1-e2e-real-core-5/sha", copy);
  expect(check("1")).toMatchObject({ status: 0, stderr: "" });
  expect(check("2").status).toBe(1);
});
