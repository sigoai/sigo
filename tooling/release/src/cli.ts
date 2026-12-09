// Official Service release (ADR-0040), run by `.github/workflows/release.yml`.
//
// Forward releases require a verified artifact from the trusted build job.
//   node tooling/release/src/cli.ts rollback --env <staging|production>
//   node tooling/release/src/cli.ts baseline --env production
//
// deploy: records each Worker's active version, applies additive D1 migrations, deploys Relay -> API -> Web with
// `wrangler deploy --env <env>`, waits for each version probe, and verifies the public contract. Failure during
// deployment or verification restores the Workers' prior versions in reverse order. D1
// migrations are forward-only and are never rolled back, so every migration must stay compatible with the previous
// release (split destructive changes across two releases).
//
// rollback: moves every Worker back to its previous version (`wrangler rollback`), in reverse deploy order. Rolling
// forward is a normal release of a fixed commit.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

import { digestSchema, githubIdSchema, packArtifact, withVerifiedArtifact } from "./artifact.ts";
import {
  readBaseline,
  sameVersions,
  writeBaseline,
  type Baseline,
  type BaselineQuery,
} from "./baseline.ts";
import {
  MIGRATIONS_DIRECTORY,
  ORIGINS,
  readActiveVersion,
  readRuntimeSha,
  releaseEnvironmentSchema,
  reportsSha,
  shaSchema,
  TARGETS,
  type ReleaseEnvironment,
  type Target,
  type TargetName,
} from "./plan.ts";
import { requestPublic, smoke } from "./smoke.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const PROBE_TIMEOUT_MS = 180_000;
const PROBE_INTERVAL_MS = 5_000;

function wrangler(
  directory: string,
  args: readonly string[],
  capture = false,
  artifact?: string,
): string {
  const config = artifact
    ? resolve(artifact, directory, "wrangler.json")
    : resolve(ROOT, directory, "wrangler.jsonc");
  const result = spawnSync("pnpm", ["exec", "wrangler", ...args, "--config", config], {
    cwd: resolve(ROOT, "tooling/release"),
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.status !== 0)
    throw new Error(`wrangler ${args.join(" ")} failed in ${directory} (exit ${result.status})`);
  return result.stdout ?? "";
}

function activeVersion(target: Target, env: ReleaseEnvironment): string | undefined {
  try {
    return readActiveVersion(
      wrangler(
        target.directory,
        ["deployments", "status", "--json", "--env", env, "--name", workerName(target, env)],
        true,
      ),
    );
  } catch {
    // The deployment may not exist yet, or its status could not be read.
    return undefined;
  }
}

function workerName(target: Target, env: ReleaseEnvironment): string {
  return `sigo-${target.name}${env === "staging" ? "-staging" : ""}`;
}

function activeVersions(env: ReleaseEnvironment): Partial<Record<TargetName, string>> {
  return Object.fromEntries(TARGETS.map((target) => [target.name, activeVersion(target, env)]));
}

function completeVersions(env: ReleaseEnvironment): Baseline["versions"] {
  const { relay, server, web } = activeVersions(env);
  if (!relay || !server || !web) {
    throw new Error(`Could not identify one active version for each Worker in ${env}`);
  }
  return { relay, server, web };
}

function summary(line: string) {
  console.log(line);
  const file = process.env["GITHUB_STEP_SUMMARY"];
  if (file) appendFileSync(file, `${line}\n`);
}

async function probeSha(url: string, sha: string): Promise<boolean> {
  const response = await requestPublic(url);
  const body: unknown = response.ok ? await response.json() : undefined;
  return reportsSha(body, sha);
}

async function waitForSha(url: string, sha: string) {
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      if (await probeSha(url, sha)) return;
      last = "different or unavailable version";
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((done) => setTimeout(done, PROBE_INTERVAL_MS));
  }
  throw new Error(
    `${url} did not report ${sha} within ${PROBE_TIMEOUT_MS / 1000}s (last: ${last})`,
  );
}

async function productionBaseline(): Promise<BaselineQuery> {
  const baseline = await readBaseline();
  if (baseline.status !== "verified") return baseline;
  const { record } = baseline;
  if (!sameVersions(record.versions, activeVersions("production"))) {
    return { status: "inconsistent", reason: "Production Worker versions differ from the record" };
  }
  const matches = await Promise.all(
    TARGETS.map((target) =>
      probeSha(target.probe(ORIGINS.production), record.sha).catch(() => false),
    ),
  );
  if (!matches.every(Boolean) || !sameVersions(record.versions, activeVersions("production"))) {
    return {
      status: "inconsistent",
      reason: "Could not confirm the recorded version set in production",
    };
  }
  return baseline;
}

async function verifyRelease(
  env: ReleaseEnvironment,
  sha: string,
  versions = completeVersions(env),
): Promise<Baseline> {
  const origins = ORIGINS[env];
  await Promise.all(TARGETS.map((target) => waitForSha(target.probe(origins), sha)));
  await smoke(origins);
  if (!sameVersions(versions, completeVersions(env))) {
    throw new Error(`Active Worker versions changed during ${env} verification`);
  }
  summary(`- ${env} smoke passed`);
  return { schema: 1, sha, versions };
}

async function recordProduction(env: ReleaseEnvironment, verified: Baseline) {
  if (env !== "production") return;
  // The release workflow serializes production deployment and rollback. A failed write can
  // have committed, so leave the verified deployment live and let the query reconcile it.
  await writeBaseline(verified);
  summary(`- Recorded production baseline ${verified.sha}`);
}

async function restoreWorkers(
  env: ReleaseEnvironment,
  deployed: readonly Target[],
  previous: Partial<Record<TargetName, string>>,
  message: string,
) {
  for (const target of deployed.toReversed()) {
    const version = previous[target.name];
    if (!version) {
      summary(`- ${target.name}: no known previous version to restore`);
      continue;
    }
    try {
      wrangler(target.directory, [
        "rollback",
        version,
        "--env",
        env,
        "--name",
        workerName(target, env),
        "--yes",
        "--message",
        message,
      ]);
      if (activeVersion(target, env) !== version) {
        throw new Error(`Could not confirm ${version} is serving all traffic`);
      }
      summary(`- ${target.name} restored active version ${version}`);
    } catch (error) {
      summary(
        `- ${target.name} could not be restored: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  try {
    const restored = completeVersions(env);
    const { relay, server, web } = previous;
    if (!relay || !server || !web || !sameVersions({ relay, server, web }, restored)) {
      throw new Error("Previous Worker version set is unavailable or only partially restored");
    }
    const sha = rollbackSha(env, restored);
    await Promise.all(TARGETS.map((target) => waitForSha(target.probe(ORIGINS[env]), sha)));
    if (!sameVersions(restored, completeVersions(env))) {
      throw new Error("Active Worker versions changed during restoration verification");
    }
    summary(`- ${env} restoration verified at ${sha}`);
  } catch (error) {
    summary(
      `- ${env} restoration could not be verified: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function deploy(
  env: ReleaseEnvironment,
  sha: string,
  release: string,
  artifact: string,
  identity: { id: string; digest: string },
) {
  const origins = ORIGINS[env];
  if (env === "production") summary(`- Starting baseline: ${(await productionBaseline()).status}`);
  const previous = activeVersions(env);
  summary(`## Release ${release} of ${sha} to ${env}`);
  summary(`- Verified artifact ${identity.id} (SHA-256 ${identity.digest})`);
  for (const [name, version] of Object.entries(previous))
    summary(`- ${name} before: ${version ?? "unknown"}`);

  wrangler(
    MIGRATIONS_DIRECTORY,
    ["d1", "migrations", "apply", "DB", "--remote", "--env", env],
    false,
    artifact,
  );
  summary("- D1 migrations applied");

  const deployed: Target[] = [];
  let verified: Baseline;
  try {
    for (const target of TARGETS) {
      const vars = target.runtimeVars
        ? ["--var", `SIGO_RELEASE_SHA:${sha}`, "--var", `SIGO_RELEASE:${release}`]
        : [];
      deployed.push(target);
      const output = resolve(artifact, target.directory, "dist");
      const entry = target.runtimeVars ? [resolve(output, "index.js")] : ["--assets", output];
      wrangler(
        target.directory,
        [
          "deploy",
          ...entry,
          "--no-bundle",
          "--no-autoconfig",
          "--env",
          env,
          "--name",
          workerName(target, env),
          ...vars,
        ],
        false,
        artifact,
      );
      await waitForSha(target.probe(origins), sha);
      summary(`- ${target.name} live at ${target.probe(origins)}`);
    }
    verified = await verifyRelease(env, sha);
    for (const [target, version] of Object.entries(verified.versions)) {
      summary(`- ${target} verified version: ${version}`);
    }
  } catch (error) {
    summary(`- FAILED: ${error instanceof Error ? error.message : String(error)}`);
    await restoreWorkers(env, deployed, previous, `Automatic rollback of release ${release}`);
    throw error;
  }
  await recordProduction(env, verified);
}

function rollbackSha(env: ReleaseEnvironment, versions: Baseline["versions"]): string {
  const commits = TARGETS.filter((target) => target.runtimeVars).map((target) =>
    readRuntimeSha(
      wrangler(
        target.directory,
        [
          "versions",
          "view",
          versions[target.name],
          "--json",
          "--env",
          env,
          "--name",
          workerName(target, env),
        ],
        true,
      ),
    ),
  );
  const [sha] = commits;
  if (!sha || !commits.every((commit) => commit === sha)) {
    throw new Error("Rolled-back Relay and API versions do not belong to the same release");
  }
  return sha;
}

async function rollback(env: ReleaseEnvironment) {
  const previous = completeVersions(env);
  const attempted: Target[] = [];
  let verified: Baseline;
  try {
    for (const target of TARGETS.toReversed()) {
      attempted.push(target);
      wrangler(target.directory, [
        "rollback",
        "--env",
        env,
        "--name",
        workerName(target, env),
        "--yes",
        "--message",
        "Manual rollback",
      ]);
      summary(`- ${target.name} rolled back to its previous version in ${env}`);
    }
    const versions = completeVersions(env);
    verified = await verifyRelease(env, rollbackSha(env, versions), versions);
  } catch (error) {
    await restoreWorkers(
      env,
      attempted,
      previous,
      "Restoring Workers after failed manual rollback",
    );
    throw error;
  }
  try {
    await recordProduction(env, verified);
  } catch (error) {
    const message = `Rollback to ${verified.sha} passed smoke and is live. The production baseline write could not be confirmed. Reconcile the baseline before retrying rollback.`;
    summary(`- ${message}`);
    throw new Error(message, { cause: error });
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      env: { type: "string" },
      sha: { type: "string" },
      release: { type: "string" },
      workspace: { type: "string" },
      archive: { type: "string" },
      digest: { type: "string" },
      "artifact-id": { type: "string" },
      "build-attempt": { type: "string" },
    },
  });
  const command = positionals[0];
  const path = z.string().min(1);
  switch (command) {
    case "pack-artifact": {
      const artifact = await packArtifact(
        resolve(path.parse(values.workspace)),
        resolve(path.parse(values.archive)),
        shaSchema.parse(values.sha),
      );
      console.log(JSON.stringify(artifact));
      return;
    }
    case "verify-artifact":
    case "deploy": {
      const archive = resolve(path.parse(values.archive));
      const digest = digestSchema.parse(values.digest);
      const sha = shaSchema.parse(values.sha);
      const attempt = githubIdSchema.parse(values["build-attempt"]);
      if (command === "verify-artifact") {
        await withVerifiedArtifact(archive, digest, sha, attempt, () =>
          console.log(`Verified ${digest} for ${sha}`),
        );
        return;
      }
      const env = releaseEnvironmentSchema.parse(values.env);
      const id = githubIdSchema.parse(values["artifact-id"]);
      const release = githubIdSchema.parse(values.release);
      await withVerifiedArtifact(archive, digest, sha, attempt, (directory) =>
        deploy(env, sha, release, directory, { id, digest }),
      );
      return;
    }
    case "rollback":
      await rollback(releaseEnvironmentSchema.parse(values.env));
      return;
    case "baseline":
      if (values.env !== "production") throw new Error("The baseline query is for production");
      console.log(JSON.stringify(await productionBaseline()));
      return;
    default:
      throw new Error("usage: cli.ts <pack-artifact|verify-artifact|deploy|rollback|baseline>");
  }
}

await main();
