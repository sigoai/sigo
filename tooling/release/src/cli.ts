// Official Service release (ADR-0040), run by `.github/workflows/release.yml` from a built workspace:
//
//   node tooling/release/src/cli.ts deploy --env <staging|production> --sha <40-char sha> --release <id>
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
let workspace = ROOT;
const PROBE_TIMEOUT_MS = 180_000;
const PROBE_INTERVAL_MS = 5_000;

function wrangler(directory: string, args: readonly string[], capture = false): string {
  const result = spawnSync("pnpm", ["exec", "wrangler", ...args], {
    cwd: resolve(workspace, directory),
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

function restoreWorkers(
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
      summary(`- ${target.name} rolled back to ${version}`);
    } catch (error) {
      summary(
        `- ${target.name} could not be restored: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

async function deploy(env: ReleaseEnvironment, sha: string, release: string) {
  const origins = ORIGINS[env];
  if (env === "production") summary(`- Starting baseline: ${(await productionBaseline()).status}`);
  const previous = activeVersions(env);
  summary(`## Release ${release} of ${sha} to ${env}`);
  for (const [name, version] of Object.entries(previous))
    summary(`- ${name} before: ${version ?? "unknown"}`);

  wrangler(MIGRATIONS_DIRECTORY, ["d1", "migrations", "apply", "DB", "--remote", "--env", env]);
  summary("- D1 migrations applied");

  const deployed: Target[] = [];
  let verified: Baseline;
  try {
    for (const target of TARGETS) {
      const vars = target.runtimeVars
        ? ["--var", `SIGO_RELEASE_SHA:${sha}`, "--var", `SIGO_RELEASE:${release}`]
        : [];
      deployed.push(target);
      wrangler(target.directory, [
        "deploy",
        "--env",
        env,
        "--name",
        workerName(target, env),
        ...vars,
      ]);
      await waitForSha(target.probe(origins), sha);
      summary(`- ${target.name} live at ${target.probe(origins)}`);
    }
    verified = await verifyRelease(env, sha);
  } catch (error) {
    summary(`- FAILED: ${error instanceof Error ? error.message : String(error)}`);
    restoreWorkers(env, deployed, previous, `Automatic rollback of release ${release}`);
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
    restoreWorkers(env, attempted, previous, "Restoring Workers after failed manual rollback");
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
    },
  });
  const env = releaseEnvironmentSchema.parse(values.env);
  if (values.workspace) workspace = resolve(values.workspace);
  switch (positionals[0]) {
    case "deploy":
      await deploy(env, shaSchema.parse(values.sha), values.release ?? "local");
      return;
    case "rollback":
      await rollback(env);
      return;
    case "baseline":
      if (env !== "production") throw new Error("The baseline query is for production");
      console.log(JSON.stringify(await productionBaseline()));
      return;
    default:
      throw new Error(
        "usage: cli.ts <deploy|rollback|baseline> --env <staging|production> [--sha <sha> --release <id>] [--workspace <path>]",
      );
  }
}

await main();
