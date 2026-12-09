import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, it } from "vitest";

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

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "sigo-release-"));
  const pnpm = join(directory, "pnpm");
  writeFileSync(pnpm, `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}" "$@"\n`);
  chmodSync(pnpm, 0o700);
  writeFileSync(
    join(directory, "production.json"),
    JSON.stringify({
      relay: { sha: OLD_SHA, version: "old-relay" },
      server: { sha: OLD_SHA, version: "old-server" },
      web: { sha: OLD_SHA, version: "old-web" },
    }),
  );
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function runRelease(...args: string[]) {
  return spawnSync(process.execPath, ["--import", FIXTURE, CLI, ...args, "--env", "production"], {
    encoding: "utf8",
    timeout: 15_000,
    env: {
      PATH: `${directory}:${process.env["PATH"] ?? ""}`,
      HOME: directory,
      RELEASE_TEST_STATE: directory,
      CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
      CLOUDFLARE_API_TOKEN: "fixture",
    },
  });
}

it("records the complete production version set after a successful release", () => {
  const deploy = runRelease("deploy", "--sha", NEW_SHA, "--release", "42");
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
  expect(events).toMatch(/smoke web\n.*baseline put/su);
});

it("keeps the previous record and restores production after a failed smoke", () => {
  writeFileSync(join(directory, "baseline.json"), JSON.stringify(oldRecord));
  writeFileSync(join(directory, "unhealthy"), "");
  const deploy = runRelease("deploy", "--sha", NEW_SHA, "--release", "42");
  expect(deploy.status).toBe(1);
  expect(deploy.stderr).toContain("Smoke check");

  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toEqual({ status: "verified", record: oldRecord });
  expect(readFileSync(join(directory, "events"), "utf8")).not.toContain("baseline put");
});

it("records the previous version set after a verified manual rollback", () => {
  const deploy = runRelease("deploy", "--sha", NEW_SHA, "--release", "42");
  expect(deploy).toMatchObject({ status: 0, stderr: "" });

  const rollback = runRelease("rollback");
  expect(rollback).toMatchObject({ status: 0, stderr: "" });

  const query = runRelease("baseline");
  expect(query).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(query.stdout)).toEqual({ status: "verified", record: oldRecord });
});

it("restores and records production during a baseline read outage", () => {
  const deploy = runRelease("deploy", "--sha", NEW_SHA, "--release", "42");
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
  const deploy = runRelease("deploy", "--sha", NEW_SHA, "--release", "42");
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
  const deploy = runRelease("deploy", "--sha", NEW_SHA, "--release", "42");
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
