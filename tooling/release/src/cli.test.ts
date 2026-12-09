import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/cloudflare.mjs", import.meta.url));
const OLD_SHA = "1111111111111111111111111111111111111111";
const NEW_SHA = "2222222222222222222222222222222222222222";
const oldRecord = {
  schema: 1,
  sha: OLD_SHA,
  versions: { relay: "old-relay", server: "old-server", web: "old-web" },
};
let directory: string;
let artifactDirectory: string;
let artifact: string;
let digest: string;
const github = {
  GITHUB_REPOSITORY: "sigoai/sigo",
  GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF: "sigoai/sigo/.github/workflows/release.yml@refs/heads/main",
  GITHUB_RUN_ID: "42",
  GITHUB_RUN_ATTEMPT: "2",
  GITHUB_WORKFLOW_SHA: OLD_SHA,
};

beforeAll(() => {
  artifactDirectory = mkdtempSync(join(tmpdir(), "sigo-release-build-"));
  artifact = join(artifactDirectory, "official-service.tar.gz");
  for (const target of ["relay", "server", "web"]) {
    const directory = join(artifactDirectory, "apps", target);
    mkdirSync(join(directory, "dist"), { recursive: true });
    writeFileSync(join(directory, "wrangler.jsonc"), '{"env":{"staging":{},"production":{}}}');
    if (target === "web") {
      writeFileSync(join(directory, "dist", "index.html"), "<!doctype html>");
      writeFileSync(
        join(directory, "dist", "version.json"),
        JSON.stringify({ service: "sigo-web", sha: NEW_SHA, mode: "official-service" }),
      );
    } else {
      writeFileSync(join(directory, "dist", "index.js"), "export default {};");
    }
  }
  const migrations = join(artifactDirectory, "apps/server/migrations");
  mkdirSync(migrations);
  writeFileSync(join(migrations, "0000_initial.sql"), "CREATE TABLE records (id INT);");
  const pack = spawnSync(
    process.execPath,
    [
      CLI,
      "pack-artifact",
      "--workspace",
      artifactDirectory,
      "--archive",
      artifact,
      "--sha",
      NEW_SHA,
    ],
    { env: { ...process.env, ...github }, encoding: "utf8" },
  );
  if (pack.status !== 0) throw new Error(pack.stderr);
  digest = JSON.parse(pack.stdout).digest;
});

afterAll(() => {
  rmSync(artifactDirectory, { recursive: true, force: true });
});

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "sigo-release-"));
  const pnpm = join(directory, "pnpm");
  writeFileSync(pnpm, `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}" "$@"\n`);
  chmodSync(pnpm, 0o700);
  for (const environment of ["staging", "production"]) {
    writeFileSync(
      join(directory, `${environment}.json`),
      JSON.stringify(
        Object.fromEntries(
          Object.entries(oldRecord.versions).map(([target, version]) => [
            target,
            { sha: OLD_SHA, version },
          ]),
        ),
      ),
    );
  }
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function runRelease(...args: string[]) {
  return runIn("production", ...args);
}

function runIn(environment: string, ...args: string[]) {
  return spawnSync(process.execPath, ["--import", FIXTURE, CLI, ...args, "--env", environment], {
    encoding: "utf8",
    timeout: 15_000,
    env: {
      ...github,
      PATH: `${directory}:${process.env["PATH"] ?? ""}`,
      HOME: directory,
      RELEASE_TEST_STATE: directory,
      CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
      CLOUDFLARE_API_TOKEN: "fixture",
    },
  });
}

function deployArtifact(environment: string, sha = NEW_SHA, buildAttempt = "2") {
  return runIn(
    environment,
    "deploy",
    "--sha",
    sha,
    "--release",
    "42",
    "--archive",
    artifact,
    "--digest",
    digest,
    "--artifact-id",
    "137",
    "--build-attempt",
    buildAttempt,
  );
}

it("promotes the same archive through staging and production", () => {
  const staging = deployArtifact("staging");
  const production = deployArtifact("production");
  for (const result of [staging, production]) {
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout).toContain(`Verified artifact 137 (SHA-256 ${digest})`);
  }
  const events = readFileSync(join(directory, "events"), "utf8");
  expect(events).toMatch(
    /migrations staging\ndeploy staging relay\ndeploy staging server\ndeploy staging web\nsmoke staging web/u,
  );
  expect(events).toMatch(
    /migrations production\ndeploy production relay\ndeploy production server\ndeploy production web\nsmoke production web\nbaseline put/u,
  );
});

it("rejects a candidate or trusted build attempt mismatch before applying D1 migrations", () => {
  const wrongSha = deployArtifact("staging", OLD_SHA);
  expect(wrongSha.status).toBe(1);
  expect(wrongSha.stderr).toContain("Release archive candidate SHA mismatch");

  const wrongAttempt = deployArtifact("production", NEW_SHA, "3");
  expect(wrongAttempt.status).toBe(1);
  expect(wrongAttempt.stderr).toContain("Release archive trusted build origin mismatch");
  expect(() => readFileSync(join(directory, "events"), "utf8")).toThrow(/ENOENT/u);
});

it("restores all staging Workers after smoke failure and leaves production unrecorded", () => {
  writeFileSync(join(directory, "staging-unhealthy"), "");
  const deployment = deployArtifact("staging");
  expect(deployment.status).toBe(1);
  expect(deployment.stderr).toContain("Smoke check");
  const staging = JSON.parse(readFileSync(join(directory, "staging.json"), "utf8"));
  expect(staging).toMatchObject({
    relay: { sha: OLD_SHA, version: "old-relay" },
    server: { sha: OLD_SHA, version: "old-server" },
    web: { sha: OLD_SHA, version: "old-web" },
  });
  const events = readFileSync(join(directory, "events"), "utf8");
  expect(events).toMatch(/rollback staging web\nrollback staging server\nrollback staging relay/u);
  expect(events).not.toMatch(/production|baseline put/u);
});

it("records the complete production version set after a successful release", () => {
  const deploy = deployArtifact("production");
  expect(deploy).toMatchObject({ status: 0, stderr: "" });

  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toEqual({
    status: "verified",
    record: {
      schema: 1,
      sha: NEW_SHA,
      versions: { relay: "new-relay", server: "new-server", web: "new-web" },
    },
  });
  const events = readFileSync(join(directory, "events"), "utf8");
  expect(events).toMatch(/smoke production web\n.*baseline put/su);
});

it("keeps the previous record and restores production after a failed smoke", () => {
  writeFileSync(join(directory, "baseline.json"), JSON.stringify(oldRecord));
  writeFileSync(join(directory, "unhealthy"), "");
  const deploy = deployArtifact("production");
  expect(deploy.status).toBe(1);
  expect(deploy.stderr).toContain("Smoke check");

  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toEqual({ status: "verified", record: oldRecord });
  expect(readFileSync(join(directory, "events"), "utf8")).not.toContain("baseline put");
});

it("reports an inconsistent production baseline after a partial automatic restore", () => {
  writeFileSync(join(directory, "baseline.json"), JSON.stringify(oldRecord));
  writeFileSync(join(directory, "unhealthy"), "");
  writeFileSync(join(directory, "rollback-blocked-web"), "");

  const deploy = deployArtifact("production");
  expect(deploy.status).toBe(1);
  expect(deploy.stdout).toContain("production restoration could not be verified");
  const events = readFileSync(join(directory, "events"), "utf8");
  expect(events).toMatch(/rollback production server\nrollback production relay/u);
  expect(events).not.toContain("baseline put");
  const baseline = runRelease("baseline");
  expect(JSON.parse(baseline.stdout)).toMatchObject({ status: "inconsistent" });
});

it("records the previous version set after a verified manual rollback", () => {
  const deploy = deployArtifact("production");
  expect(deploy).toMatchObject({ status: 0, stderr: "" });

  const rollback = runRelease("rollback");
  expect(rollback).toMatchObject({ status: 0, stderr: "" });

  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toEqual({ status: "verified", record: oldRecord });
});

it("restores and records production during a baseline read outage", () => {
  const deploy = deployArtifact("production");
  expect(deploy).toMatchObject({ status: 0, stderr: "" });
  const outage = join(directory, "baseline-read-unavailable");
  writeFileSync(outage, "");
  const unavailable = runRelease("baseline");
  expect(unavailable.status).toBe(1);
  expect(unavailable.stderr).toContain("Reading the production baseline failed (HTTP 503)");

  const rollback = runRelease("rollback");
  expect(rollback).toMatchObject({ status: 0, stderr: "" });

  rmSync(outage);
  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toEqual({ status: "verified", record: oldRecord });
});

it("reports the live rollback when storing its verified baseline fails", () => {
  const deploy = deployArtifact("production");
  expect(deploy).toMatchObject({ status: 0, stderr: "" });
  writeFileSync(join(directory, "baseline-write-unavailable"), "");

  const rollback = runRelease("rollback");
  expect(rollback.status).toBe(1);
  expect(rollback.stderr).toContain(`Rollback to ${OLD_SHA} passed smoke and is live.`);
  expect(rollback.stderr).toContain("The production baseline write could not be confirmed.");
  expect(rollback.stderr).toContain("Reconcile the baseline before retrying rollback.");

  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toMatchObject({ status: "inconsistent" });
});

it("restores the prior production set if the manual rollback fails smoke", () => {
  const deploy = deployArtifact("production");
  expect(deploy).toMatchObject({ status: 0, stderr: "" });
  writeFileSync(join(directory, "unhealthy"), "");

  const rollback = runRelease("rollback");
  expect(rollback.status).toBe(1);
  expect(rollback.stderr).toContain("Smoke check");

  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toMatchObject({ status: "verified", record: { sha: NEW_SHA } });
  const events = readFileSync(join(directory, "events"), "utf8");
  expect(events.match(/baseline put/gu)).toHaveLength(1);
});

it("distinguishes a missing baseline from a mismatch even when a bypass deployment reports the same commit", () => {
  const missing = runRelease("baseline");
  expect(missing).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(missing.stdout)).toEqual({ status: "missing" });

  const bypassVersions = { ...oldRecord.versions, relay: "bypass-relay" };
  writeFileSync(
    join(directory, "baseline.json"),
    JSON.stringify({ ...oldRecord, versions: bypassVersions }),
  );
  const drift = runRelease("baseline");
  expect(drift).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(drift.stdout)).toMatchObject({ status: "inconsistent" });
});

it("reports a probe mismatch even when the production Worker IDs match the record", () => {
  writeFileSync(join(directory, "baseline.json"), JSON.stringify({ ...oldRecord, sha: NEW_SHA }));
  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toMatchObject({ status: "inconsistent" });
});
