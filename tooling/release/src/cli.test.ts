import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import { drillFixture } from "./drill-fixture.ts";
import { writeWorkspace } from "./workspace-fixture.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/cloudflare.mjs", import.meta.url));
const PRIOR_SHA = "3333333333333333333333333333333333333333";
const OLD_SHA = "1111111111111111111111111111111111111111";
const NEW_SHA = "2222222222222222222222222222222222222222";
const both = (sha: string) => ({ service: sha, web: sha });
const oldRecord = {
  schema: 3,
  shas: both(OLD_SHA),
  deployments: {
    relay: { id: "deployment-1", version: "old-relay" },
    server: { id: "deployment-1", version: "old-server" },
    web: { id: "deployment-1", version: "old-web" },
  },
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
  writeWorkspace(artifactDirectory, NEW_SHA);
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
  for (const profile of ["small", "full", "capacity", "release"]) {
    const report = drillFixture(profile);
    writeFileSync(join(directory, profile + ".json"), JSON.stringify({ run: report.run }));
    writeFileSync(join(directory, "archive-" + report.run), JSON.stringify(report));
  }
  const pnpm = join(directory, "pnpm");
  writeFileSync(pnpm, `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}" "$@"\n`);
  chmodSync(pnpm, 0o700);
  for (const environment of ["staging", "production"]) {
    writeFileSync(
      join(directory, `${environment}.json`),
      JSON.stringify(
        Object.fromEntries(
          Object.entries(oldRecord.deployments).map(([target, { version }]) => [
            target,
            { sha: OLD_SHA, version, deployment: 1 },
          ]),
        ),
      ),
    );
  }
  writeFileSync(join(directory, "baseline.json"), JSON.stringify(oldRecord));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function runRelease(...args: string[]) {
  return runIn("production", args);
}

function runIn(environment: string, args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--import", FIXTURE, CLI, ...args, "--env", environment], {
    encoding: "utf8",
    timeout: 15_000,
    env: {
      ...github,
      PATH: `${directory}:${process.env["PATH"] ?? ""}`,
      HOME: directory,
      RELEASE_TEST_STATE: directory,
      CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
      CLOUDFLARE_API_TOKEN: environment === "staging" ? "fixture-staging-edit" : "fixture",
      CLOUDFLARE_RELEASE_READ_TOKEN: "fixture-read-only",
      ...extraEnv,
    },
  });
}

function approval(extraEnv: Record<string, string> = {}, units = ["service", "web"]) {
  const baseline = runRelease("baseline");
  if (baseline.status !== 0) throw new Error(baseline.stderr);
  const snapshot = JSON.parse(baseline.stdout);
  const plan = {
    candidate: NEW_SHA,
    units,
    baseline: snapshot,
  };
  return runIn(
    "production",
    ["authorize", "--artifact-id", "137", "--digest", digest, "--build-attempt", "2"],
    {
      RELEASE_PLAN: JSON.stringify(plan),
      ...extraEnv,
    },
  );
}

function authorizeArtifact(units?: string[]) {
  const result = approval({}, units);
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function deployArtifact(
  environment: string,
  options: {
    authorization?: string;
    staged?: string;
    sha?: string;
    buildAttempt?: string;
    attempt?: string;
    event?: string;
  } = {},
) {
  const args = [
    "deploy",
    "--sha",
    options.sha ?? NEW_SHA,
    "--release",
    "42",
    "--archive",
    artifact,
    "--digest",
    digest,
    "--artifact-id",
    "137",
    "--build-attempt",
    options.buildAttempt ?? "2",
    ...(options.authorization ? ["--authorization", options.authorization] : []),
    ...(options.staged ? ["--staged", options.staged] : []),
  ];
  return runIn(environment, args, {
    ...(options.attempt ? { GITHUB_RUN_ATTEMPT: options.attempt } : {}),
    ...(options.event ? { GITHUB_EVENT_NAME: options.event } : {}),
  });
}

function stage(authorization = authorizeArtifact()) {
  const staging = deployArtifact("staging", { authorization });
  if (staging.status !== 0) throw new Error(staging.stderr);
  const staged = staging.stdout.trim().split("\n").at(-1) ?? "";
  return { authorization, staged, staging };
}

function readRecord() {
  return JSON.parse(readFileSync(join(directory, "baseline.json"), "utf8"));
}

function readEvents() {
  return readFileSync(join(directory, "events"), "utf8");
}

it("rejects an unapproved forward promotion before applying migrations", () => {
  const deployment = deployArtifact("production");
  expect(deployment.status).toBe(1);
  expect(deployment.stderr).toContain("Release authorization is required");
  expect(() => readEvents()).toThrow(/ENOENT/u);
});

it("rejects release authorization when the build attempt does not match the current attempt", () => {
  const auth = approval({ GITHUB_RUN_ATTEMPT: "3" });
  expect(auth.status).toBe(1);
  expect(auth.stderr).toContain("The artifact must be built in this release attempt");
  expect(() => readEvents()).toThrow(/ENOENT/u);
});

it("promotes the same archive through staging and production", () => {
  const options = stage();
  const production = deployArtifact("production", options);
  for (const result of [options.staging, production]) {
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout).toContain(`Verified artifact 137 (SHA-256 ${digest})`);
  }
  expect(readEvents()).toMatch(
    /migrations staging\ndeploy staging relay\ndeploy staging server\ndeploy staging web\nsmoke staging web/u,
  );
  expect(readEvents()).toMatch(
    /migrations production\ndeploy production relay\ndeploy production server\ndeploy production web\nsmoke production web\nbaseline put/u,
  );
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "verified",
    shas: both(NEW_SHA),
  });
  expect(readRecord()).toEqual({
    schema: 3,
    shas: both(NEW_SHA),
    deployments: {
      relay: { id: "deployment-2", version: "new-relay" },
      server: { id: "deployment-2", version: "new-server" },
      web: { id: "deployment-2", version: "new-web" },
    },
  });
});

it("promotes an archive that a Mac built, under the release locks", () => {
  const local = { SIGO_LOCAL_RELEASE: "local-20270102-231500" };
  const run = ["--artifact-id", "local-20270102-231500", "--build-attempt", "1"];
  const archive = join(directory, "local.tar.gz");
  const packed = runIn(
    "production",
    ["pack-artifact", "--workspace", artifactDirectory, "--archive", archive, "--sha", NEW_SHA],
    local,
  );
  const built = ["--digest", JSON.parse(packed.stdout).digest, ...run];
  const baseline = JSON.parse(runRelease("baseline").stdout);
  const plan = { candidate: NEW_SHA, units: ["service", "web"], baseline };
  const authorization = runIn("production", ["authorize", ...built], {
    ...local,
    RELEASE_PLAN: JSON.stringify(plan),
  }).stdout.trim();
  const release = ["--release", "local-20270102-231500", "--authorization", authorization];
  const args = ["deploy", "--sha", NEW_SHA, "--archive", archive, ...built, ...release];

  // A GitHub run cannot deploy what a Mac built.
  const github = runIn("staging", args);
  expect(github.stderr).toContain("Release archive trusted build origin mismatch");
  const staging = runIn("staging", args, local);
  expect(staging).toMatchObject({ status: 0, stderr: "" });
  const staged = staging.stdout.trim().split("\n").at(-1) ?? "";
  const production = runIn("production", [...args, "--staged", staged], local);
  expect(production).toMatchObject({ status: 0, stderr: "" });
  expect(readRecord()).toMatchObject({ shas: both(NEW_SHA) });
  expect(readFileSync(join(directory, "lock-events"), "utf8")).toBe(
    "lock lock-staging.json\nunlock lock-staging.json\nlock lock-production.json\nunlock lock-production.json\n",
  );
});

it("changes nothing when the release lock cannot be taken", () => {
  const authorization = authorizeArtifact();
  writeFileSync(join(directory, "lock-unavailable"), "");
  const result = deployArtifact("staging", { authorization });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Taking the staging release lock failed (HTTP 403)");
  expect(() => readEvents()).toThrow(/ENOENT/u);
});

it("releases the Service alone and leaves Web as it is, then lets Web follow", () => {
  const service = stage(authorizeArtifact(["service"]));
  expect(deployArtifact("production", service)).toMatchObject({ status: 0, stderr: "" });
  expect(readEvents()).not.toContain("deploy production web");
  expect(readRecord()).toMatchObject({
    shas: { service: NEW_SHA, web: OLD_SHA },
    deployments: { server: { version: "new-server" }, web: { version: "old-web" } },
  });
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "verified",
    shas: { service: NEW_SHA, web: OLD_SHA },
  });

  const before = readEvents();
  const web = stage(authorizeArtifact(["web"]));
  expect(deployArtifact("production", web)).toMatchObject({ status: 0, stderr: "" });
  expect(readEvents().slice(before.length)).not.toMatch(/migrations|deploy \w+ (?:relay|server)/u);
  expect(readRecord()).toMatchObject({ shas: both(NEW_SHA) });

  // A rollback undoes the last release only.
  expect(runRelease("rollback")).toMatchObject({ status: 0, stderr: "" });
  expect(readRecord()).toMatchObject({ shas: { service: NEW_SHA, web: OLD_SHA } });
});

it("restores only the Service when its own release fails", () => {
  const options = stage(authorizeArtifact(["service"]));
  writeFileSync(join(directory, "unhealthy-production-old-web"), "");
  expect(deployArtifact("production", options).status).toBe(1);
  expect(readEvents()).toMatch(/rollback production server\nrollback production relay/u);
  expect(readEvents()).not.toContain("rollback production web");
});

it("observes separate commits when the production record is missing", () => {
  expect(deployArtifact("production", stage(authorizeArtifact(["service"]))).status).toBe(0);
  rmSync(join(directory, "baseline.json"));
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "reconcile",
    shas: { service: NEW_SHA, web: OLD_SHA },
  });
});

it("needs the Service and Web in a first release", () => {
  writeFileSync(join(directory, "staging.json"), "{}");
  const result = deployArtifact("staging", { authorization: authorizeArtifact(["service"]) });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("has to include the Service and Web");
  expect(() => readEvents()).toThrow(/ENOENT/u);
});

it("rejects a candidate or trusted build attempt mismatch before applying D1 migrations", () => {
  const wrongSha = deployArtifact("staging", { sha: OLD_SHA });
  expect(wrongSha.status).toBe(1);
  expect(wrongSha.stderr).toContain("Release archive candidate SHA mismatch");

  const wrongAttempt = deployArtifact("production", { buildAttempt: "3" });
  expect(wrongAttempt.status).toBe(1);
  expect(wrongAttempt.stderr).toContain("Release archive trusted build origin mismatch");
  expect(() => readEvents()).toThrow(/ENOENT/u);
});

it("requires a fresh build and authorization for a workflow retry", () => {
  const options = stage();
  const result = deployArtifact("production", { ...options, attempt: "3" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Release authorization does not match");
  expect(readEvents()).not.toContain("migrations production");
});

it("rejects an authorization for another artifact", () => {
  const authorization = JSON.parse(authorizeArtifact());
  authorization.artifact.id = "138";
  const result = deployArtifact("staging", { authorization: JSON.stringify(authorization) });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Release authorization does not match");
  expect(() => readEvents()).toThrow(/ENOENT/u);
});

it.each(["unauthorized", "partial"])(
  "rejects %s staging deployment reads before mutation",
  (failure) => {
    const authorization = authorizeArtifact();
    if (failure === "partial") {
      writeFileSync(
        join(directory, "staging.json"),
        JSON.stringify({
          relay: { deployment: 1, version: "old-relay", sha: OLD_SHA },
        }),
      );
    } else {
      writeFileSync(join(directory, "deployment-read-unavailable-staging-web"), "");
    }
    const result = deployArtifact("staging", { authorization });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      failure === "partial"
        ? "staging has only a partial Worker deployment"
        : "staging web deployments failed (HTTP 403)",
    );
    expect(() => readEvents()).toThrow(/ENOENT/u);
  },
);

it("allows staging only when the authenticated inventory and all probes confirm it is empty", () => {
  writeFileSync(join(directory, "staging.json"), "{}");
  expect(deployArtifact("staging", { authorization: authorizeArtifact() }).status).toBe(0);
  expect(readEvents()).toContain("migrations staging");
});

it("waits for Cloudflare to report the deployed Worker versions before verifying staging", () => {
  writeFileSync(join(directory, "stale-staging-new-web"), "");
  const result = deployArtifact("staging", { authorization: authorizeArtifact() });
  expect(result).toMatchObject({ status: 0, stderr: "" });
  expect(result.stdout).toContain("web verified deployment: deployment-2 (version new-web)");
  expect(readEvents()).not.toContain("rollback staging");
});

it("rejects an unexpected Worker version even when the public SHA matches", () => {
  writeFileSync(join(directory, "replace-on-deploy-staging-web"), "");
  const result = deployArtifact("staging", { authorization: authorizeArtifact() });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("web: expected version new-web, observed unexpected-web");
  expect(result.stdout).not.toContain("web verified deployment:");
});

it("restores staging if Wrangler exits successfully without reporting the deployed version", () => {
  writeFileSync(join(directory, "omit-deploy-output-staging-web"), "");
  const result = deployArtifact("staging", { authorization: authorizeArtifact() });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "Wrangler did not report an unambiguous deployment version for sigo-web-staging",
  );
  expect(result.stdout).toContain(`staging restoration verified at ${OLD_SHA}`);
});

it("detects a same-version redeployment during staging smoke checks", () => {
  writeFileSync(join(directory, "redeploy-during-smoke-staging-new-web"), "");
  const result = deployArtifact("staging", { authorization: authorizeArtifact() });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "web: expected deployment deployment-2 (version new-web), observed deployment-3 (version new-web)",
  );
  expect(result.stdout).not.toContain("web verified deployment:");
});

it("restores all staging Workers after smoke failure and leaves production unrecorded", () => {
  const authorization = authorizeArtifact();
  writeFileSync(join(directory, "unhealthy-staging-new-web"), "");
  const deployment = deployArtifact("staging", { authorization });
  expect(deployment.status).toBe(1);
  expect(deployment.stderr).toContain("Smoke check");
  expect(readEvents()).toMatch(
    /rollback staging web\nrollback staging server\nrollback staging relay/u,
  );
  expect(readEvents()).not.toMatch(
    /migrations production|deploy production|rollback production|baseline put/u,
  );
});

it("records a verified automatic production restoration with fresh deployment IDs", () => {
  const options = stage();
  writeFileSync(join(directory, "unhealthy-production-new-web"), "");
  writeFileSync(join(directory, "stale-production-old-relay"), "");
  const deploy = deployArtifact("production", options);
  expect(deploy.status).toBe(1);
  expect(deploy.stderr).toContain("Smoke check");
  expect(deploy.stdout).toContain(`production restoration verified at ${OLD_SHA}`);
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "verified",
    shas: both(OLD_SHA),
  });
  expect(readRecord()).toMatchObject({
    shas: both(OLD_SHA),
    deployments: { relay: { id: "deployment-3", version: "old-relay" } },
  });
});

it("refuses to roll back to a failed production candidate after automatic restoration", () => {
  const options = stage();
  const unhealthy = join(directory, "unhealthy-production-new-web");
  writeFileSync(unhealthy, "");
  expect(deployArtifact("production", options).status).toBe(1);
  rmSync(unhealthy);
  const events = readEvents();

  const result = runRelease("rollback");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("No prior verified production Worker set");
  expect(readEvents()).toBe(events);
  expect(readRecord()).toMatchObject({ shas: both(OLD_SHA) });
});

it("rolls back to the recorded predecessor even when automatic restoration polluted Worker history", () => {
  const file = join(directory, "production.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  for (const target of ["relay", "server", "web"]) {
    state[target].previous = { sha: PRIOR_SHA, version: `prior-${target}`, deployment: 0 };
  }
  writeFileSync(file, JSON.stringify(state));
  writeFileSync(
    join(directory, "rollback-production.json"),
    JSON.stringify({
      schema: 1,
      active: {
        sha: OLD_SHA,
        versions: { relay: "old-relay", server: "old-server", web: "old-web" },
      },
      previous: {
        sha: PRIOR_SHA,
        versions: { relay: "prior-relay", server: "prior-server", web: "prior-web" },
      },
      restoring: null,
    }),
  );
  const options = stage();
  const unhealthy = join(directory, "unhealthy-production-new-web");
  writeFileSync(unhealthy, "");
  expect(deployArtifact("production", options).status).toBe(1);
  rmSync(unhealthy);

  const result = runRelease("rollback");
  expect(result).toMatchObject({ status: 0, stderr: "" });
  expect(readRecord()).toMatchObject({
    shas: both(PRIOR_SHA),
    deployments: {
      relay: { version: "prior-relay" },
      server: { version: "prior-server" },
      web: { version: "prior-web" },
    },
  });
});

it("blocks staging migration when saving the recoverable staging set fails", () => {
  const authorization = authorizeArtifact();
  writeFileSync(join(directory, "record-write-blocked-staging"), "");
  const result = deployArtifact("staging", { authorization });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Writing the staging rollback record failed");
  expect(readEvents()).not.toMatch(/migrations|deploy staging|rollback staging/u);
});

it("recovers the previously verified production set after an incomplete automatic restoration", () => {
  const options = stage();
  writeFileSync(join(directory, "unhealthy-production-new-web"), "");
  const blocked = join(directory, "rollback-blocked-web");
  writeFileSync(blocked, "");
  expect(deployArtifact("production", options).status).toBe(1);
  rmSync(blocked);

  const before = readEvents();
  expect(runRelease("rollback")).toMatchObject({ status: 0, stderr: "" });
  expect(readEvents().slice(before.length)).toMatch(
    /^rollback production web\nsmoke production web\nbaseline put/u,
  );
  expect(readRecord()).toMatchObject({ shas: both(OLD_SHA) });
});

it("resumes the same rollback after the final state write fails", () => {
  expect(deployArtifact("production", stage()).status).toBe(0);
  const blocked = join(directory, "record-finalize-blocked-production");
  writeFileSync(blocked, "");
  const interrupted = runRelease("rollback");
  expect(interrupted.status).toBe(1);
  expect(interrupted.stderr).toContain(`Rollback to ${OLD_SHA} passed smoke and is live.`);
  const before = readEvents();
  rmSync(blocked);

  expect(runRelease("rollback")).toMatchObject({ status: 0, stderr: "" });
  expect(readEvents().slice(before.length)).toBe("smoke production web\nbaseline put\n");
  expect(readRecord()).toMatchObject({ shas: both(OLD_SHA) });
});

it("never reverses a completed rollback on a repeated dispatch", () => {
  expect(deployArtifact("production", stage()).status).toBe(0);
  expect(runRelease("rollback").status).toBe(0);
  const events = readEvents();
  const retry = runRelease("rollback");
  expect(retry.status).toBe(1);
  expect(retry.stderr).toContain("No prior verified production Worker set");
  expect(readEvents()).toBe(events);
  expect(readRecord()).toMatchObject({ shas: both(OLD_SHA) });
});

it("blocks a new baseline when a production restore is only partial", () => {
  const options = stage();
  writeFileSync(join(directory, "unhealthy-production-new-web"), "");
  writeFileSync(join(directory, "rollback-blocked-web"), "");

  const deploy = deployArtifact("production", options);
  expect(deploy.status).toBe(1);
  expect(deploy.stdout).toContain("production restoration could not be verified");
  expect(readEvents()).toMatch(/rollback production server\nrollback production relay/u);
  expect(readEvents()).not.toContain("baseline put");
  const baseline = runRelease("baseline");
  expect(baseline.status).toBe(1);
  expect(baseline.stderr).toContain("Smoke check");

  // Web may serve another commit than the Service, but not one that no release verified.
  rmSync(join(directory, "unhealthy-production-new-web"));
  const before = readEvents();
  const retry = deployArtifact("production", stage());
  expect(retry.status).toBe(1);
  expect(retry.stderr).toContain("differ from the verified rollback record");
  expect(readEvents().slice(before.length)).not.toMatch(/(?:migrations|deploy) production/u);
});

it("rejects a concurrent candidate after a successful production promotion", () => {
  const stale = authorizeArtifact();
  expect(deployArtifact("production", stage()).status).toBe(0);
  const retry = deployArtifact("staging", { authorization: stale });
  expect(retry.status).toBe(1);
  expect(retry.stderr).toContain("The production baseline changed");
  expect(readEvents().match(/migrations staging/gu)).toHaveLength(1);
});

it("rechecks production between staging and production and detects a same-version deployment", () => {
  const options = stage();
  const productionFile = join(directory, "production.json");
  const state = JSON.parse(readFileSync(productionFile, "utf8"));
  state.relay.deployment++;
  writeFileSync(productionFile, JSON.stringify(state));

  const result = deployArtifact("production", options);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("The production baseline changed");
  expect(readEvents()).not.toContain("migrations production");
});

it("blocks a production retry after staging's version is reactivated in a new deployment", () => {
  const options = stage();
  const stagingFile = join(directory, "staging.json");
  const state = JSON.parse(readFileSync(stagingFile, "utf8"));
  state.web.deployment++;
  writeFileSync(stagingFile, JSON.stringify(state));

  const result = deployArtifact("production", options);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("The verified staging deployment changed");
  expect(readEvents()).not.toContain("migrations production");
});

it("records a verified rollback, rejects an old plan for restored versions, and permits a fresh release", () => {
  const before = authorizeArtifact();
  expect(deployArtifact("production", stage()).status).toBe(0);
  writeFileSync(join(directory, "stale-production-old-relay"), "");
  expect(runRelease("rollback")).toMatchObject({ status: 0, stderr: "" });
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "verified",
    shas: both(OLD_SHA),
  });
  expect(readRecord()).toMatchObject({
    shas: both(OLD_SHA),
    deployments: { relay: { id: "deployment-3", version: "old-relay" } },
  });
  const stale = deployArtifact("staging", { authorization: before });
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain("The production baseline changed");
  expect(deployArtifact("production", stage()).status).toBe(0);
});

it("restores and records production during a baseline read outage", () => {
  expect(deployArtifact("production", stage()).status).toBe(0);
  const outage = join(directory, "baseline-read-unavailable");
  writeFileSync(outage, "");
  const unavailable = runRelease("baseline");
  expect(unavailable.status).toBe(1);
  expect(unavailable.stderr).toContain("Reading the production baseline failed (HTTP 503)");
  expect(runRelease("rollback")).toMatchObject({ status: 0, stderr: "" });

  rmSync(outage);
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "verified",
    shas: both(OLD_SHA),
  });
});

it("reports the live rollback when storing its verified baseline fails", () => {
  expect(deployArtifact("production", stage()).status).toBe(0);
  writeFileSync(join(directory, "baseline-write-unavailable"), "");

  const rollback = runRelease("rollback");
  expect(rollback.status).toBe(1);
  expect(rollback.stderr).toContain(`Rollback to ${OLD_SHA} passed smoke and is live.`);
  expect(rollback.stderr).toContain("The release record write could not be confirmed.");
  expect(rollback.stderr).toContain("Writing the production baseline failed");
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "reconcile",
    shas: both(OLD_SHA),
  });
});

it("restores the prior production set if the manual rollback fails smoke", () => {
  expect(deployArtifact("production", stage()).status).toBe(0);
  writeFileSync(join(directory, "unhealthy-production-old-web"), "");

  const rollback = runRelease("rollback");
  expect(rollback.status).toBe(1);
  expect(rollback.stderr).toContain("Smoke check");
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "verified",
    shas: both(NEW_SHA),
  });
  expect(readEvents().match(/baseline put/gu)).toHaveLength(2);
});

it.each(["missing", "corrupt", "legacy"])("reconciles a %s record before D1", (state) => {
  const record = join(directory, "baseline.json");
  if (state === "missing") rmSync(record);
  else if (state === "corrupt") writeFileSync(record, "broken");
  else
    writeFileSync(
      record,
      JSON.stringify({
        schema: 1,
        sha: OLD_SHA,
        versions: { relay: "old-relay", server: "old-server", web: "old-web" },
      }),
    );
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "reconcile",
    shas: both(OLD_SHA),
  });
  expect(deployArtifact("production", stage()).status).toBe(0);
  expect(readEvents()).toMatch(/baseline put\nmigrations production/u);
});

it("rejects stale plans while a missing record still requires reconciliation", () => {
  rmSync(join(directory, "baseline.json"));
  const options = stage();
  const productionFile = join(directory, "production.json");
  const state = JSON.parse(readFileSync(productionFile, "utf8"));
  state.web.deployment++;
  writeFileSync(productionFile, JSON.stringify(state));

  const result = deployArtifact("production", options);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("The production baseline changed");
  expect(readEvents()).not.toMatch(/baseline put|migrations production/u);
});

it("promotes a confirmed first release after all release suites pass", () => {
  rmSync(join(directory, "baseline.json"));
  writeFileSync(join(directory, "production.json"), "{}");
  expect(deployArtifact("production", stage()).status).toBe(0);
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({
    status: "verified",
    shas: both(NEW_SHA),
  });
});

it("blocks a second promotion when an interrupted first deployment left unverified Workers", () => {
  const stagingFile = join(directory, "staging.json");
  writeFileSync(stagingFile, "{}");
  const unhealthy = join(directory, "unhealthy-staging-new-web");
  writeFileSync(unhealthy, "");
  const authorization = authorizeArtifact();
  expect(deployArtifact("staging", { authorization }).status).toBe(1);
  rmSync(unhealthy);
  const before = readEvents();

  const retry = deployArtifact("staging", { authorization });
  expect(retry.status).toBe(1);
  expect(retry.stderr).toContain(
    "The first staging deployment left Worker versions without a verified release",
  );
  expect(readEvents()).toBe(before);
  const rollback = runIn("staging", ["rollback"]);
  expect(rollback.status).toBe(1);
  expect(rollback.stderr).toContain("No prior verified staging Worker set");
  expect(readEvents()).toBe(before);

  const state = JSON.parse(readFileSync(stagingFile, "utf8"));
  delete state.web;
  writeFileSync(stagingFile, JSON.stringify(state));
  const partial = deployArtifact("staging", { authorization });
  expect(partial.status).toBe(1);
  expect(partial.stderr).toContain("staging has only a partial Worker deployment");
  expect(readEvents()).toBe(before);
});

it("blocks planning when a missing record is accompanied by an unreadable release bucket", () => {
  rmSync(join(directory, "baseline.json"));
  writeFileSync(join(directory, "release-bucket-missing"), "");
  const result = runRelease("baseline");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("The production release state bucket could not be read");
});

it("distinguishes empty production from a partial deployment or an unreadable control plane", () => {
  rmSync(join(directory, "baseline.json"));
  const productionFile = join(directory, "production.json");
  writeFileSync(productionFile, "{}");
  expect(JSON.parse(runRelease("baseline").stdout)).toMatchObject({ status: "empty", shas: null });

  writeFileSync(productionFile, JSON.stringify({ relay: { deployment: 1, version: "old-relay" } }));
  const partial = runRelease("baseline");
  expect(partial.status).toBe(1);
  expect(partial.stderr).toContain("production has only a partial Worker deployment");

  writeFileSync(join(directory, "deployment-read-unavailable"), "");
  const unavailable = runRelease("baseline");
  expect(unavailable.status).toBe(1);
  expect(unavailable.stderr).toContain("HTTP 403");
});

it("refuses an observation with deployments changing during version probes", () => {
  writeFileSync(join(directory, "mutate-on-web-probe"), "");
  const baseline = runRelease("baseline");
  expect(baseline.status).toBe(1);
  expect(baseline.stderr).toContain("Production changed while its baseline was being observed");
});

it("refuses manual and automatic rollback to an API version without Workspace isolation", () => {
  const options = stage();
  writeFileSync(join(directory, "unfenced-old-server"), "");
  writeFileSync(join(directory, "unhealthy-production-new-web"), "");
  const deploy = deployArtifact("production", options);
  expect(deploy.status).toBe(1);
  expect(deploy.stdout + deploy.stderr).toContain("Workspace isolation");
  expect(readEvents()).not.toMatch(/rollback production/u);
  const retry = runRelease("rollback");
  expect(retry.status).toBe(1);
  expect(retry.stderr).toContain("Workspace isolation");
  expect(readEvents()).not.toMatch(/rollback production/u);
});

it("blocks a Service promotion before D1 migration when independent coverage is stale", () => {
  const options = stage();
  writeFileSync(join(directory, "stale-coverage"), "");
  const deploy = deployArtifact("production", options);
  expect(deploy.status).toBe(1);
  expect(deploy.stderr).toContain("Workspace backup");
  expect(readEvents()).not.toContain("migrations production");
});

it("allows the release that introduces backups only while no Workspace exists", () => {
  writeFileSync(join(directory, "unfenced-old-server"), "");
  writeFileSync(join(directory, "missing-coverage"), "");
  const authorization = authorizeArtifact();
  const existing = deployArtifact("staging", { authorization });
  expect(existing.status).toBe(1);
  expect(existing.stderr).toContain("Workspace backup");
  writeFileSync(join(directory, "registry-unavailable"), "");
  const unknown = deployArtifact("staging", { authorization });
  expect(unknown.status).toBe(1);
  expect(unknown.stderr).toContain("Counting staging Workspaces failed");
  expect(readEvents()).not.toMatch(/(?:migrations|deploy) staging/u);
  rmSync(join(directory, "registry-unavailable"));
  writeFileSync(join(directory, "no-workspaces"), "");
  const options = stage(authorization);
  expect(options.staging.stdout).toContain("staging has no Workspace to protect");
  const production = deployArtifact("production", options);
  expect(production.status).toBe(0);
  expect(readEvents()).toContain("migrations production");
});

it("requires coverage again once the live API has Workspace isolation, even without Workspaces", () => {
  writeFileSync(join(directory, "no-workspaces"), "");
  writeFileSync(join(directory, "missing-coverage"), "");
  const deploy = deployArtifact("staging", { authorization: authorizeArtifact() });
  expect(deploy.status).toBe(1);
  expect(deploy.stderr).toContain("Workspace backup");
  expect(readEvents()).not.toMatch(/(?:migrations|deploy) staging/u);
});

it.each([
  ["missing-drills", "Workspace recovery drill unavailable"],
  ["new-capacity", "capacity"],
  ["missing-archive", "Workspace recovery drill"],
])("warns about unverified recovery drills without blocking the release (%s)", (state, message) => {
  writeFileSync(join(directory, state), "");
  const options = stage();
  expect(options.staging.stdout).toContain("WARNING: Workspace recovery is unverified in staging");
  expect(options.staging.stdout).toContain(message);
  const production = deployArtifact("production", options);
  expect(production.status).toBe(0);
  expect(production.stdout).toContain("WARNING: Workspace recovery is unverified in production");
});

it.each(["skipWorkspaceDrillsFor", "acceptMissingCoverageFor"])(
  "limits %s to the approved manual release and to what it names",
  (exception) => {
    writeFileSync(join(directory, "missing-drills"), "");
    const authorization = JSON.parse(authorizeArtifact());
    const deploy = (env: "staging" | "production", sha: string, options = {}) => {
      authorization.plan[exception] = sha;
      const manual = { authorization: JSON.stringify(authorization), event: "workflow_dispatch" };
      return deployArtifact(env, { ...manual, ...options });
    };
    expect(deploy("staging", NEW_SHA, { event: "push" }).status).toBe(1);
    expect(deploy("staging", OLD_SHA).status).toBe(1);
    const staging = deploy("staging", NEW_SHA);
    expect(staging.status).toBe(0);
    const drills = exception === "skipWorkspaceDrillsFor";
    expect(staging.stdout.includes("Workspace recovery drills skipped")).toBe(drills);
    writeFileSync(join(directory, "stale-coverage"), "");
    expect(deploy("staging", NEW_SHA).stderr).toContain("Workspace backup");
    const staged = staging.stdout.trim().split("\n").at(-1) ?? "";
    const production = deploy("production", NEW_SHA, { staged });
    expect(production.status).toBe(drills ? 1 : 0);
    expect(production.stderr.includes("Workspace backup")).toBe(drills);
    expect(production.stdout.includes('backups are "stale coverage"')).toBe(!drills);
    expect(readEvents().includes("migrations production")).toBe(!drills);
  },
);
