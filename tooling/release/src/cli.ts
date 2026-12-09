// Official Service release (ADR-0040), run by `.github/workflows/release.yml`.
//
// Forward releases require a verified artifact from the trusted build job.
//
// deploy: records each Worker's active version, applies additive D1 migrations, deploys Relay -> API -> Web with
// `wrangler deploy --env <env>`, waits for each version probe, and verifies the public contract. Failure during
// deployment or verification restores the Workers' prior versions in reverse order. D1
// migrations are forward-only and are never rolled back, so every migration must stay compatible with the previous
// release (split destructive changes across two releases).
//
// Manual rollback restores a recorded set of verified Worker versions in reverse deploy order.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

import { digestSchema, githubIdSchema, packArtifact, withVerifiedArtifact } from "./artifact.ts";
import {
  authorize,
  fingerprint,
  readAuthorization,
  type Authorization,
  type BaselineSnapshot,
} from "./authorization.ts";
import {
  readBaseline,
  readRollbackRecord,
  sameDeployments,
  sameVersions,
  versionsOf,
  writeBaseline,
  writeRollbackRecord,
  type Baseline,
  type RollbackRecord,
  type VerifiedVersions,
  type Versions,
} from "./baseline.ts";
import {
  accountId,
  readDeployments,
  workerName,
  workerSha,
  type Deployments,
} from "./cloudflare.ts";
import {
  MIGRATIONS_DIRECTORY,
  ORIGINS,
  releaseEnvironmentSchema,
  reportsSha,
  shaSchema,
  TARGETS,
  type ReleaseEnvironment,
  type Target,
} from "./plan.ts";
import { requestPublic, smoke } from "./smoke.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const PROBE_TIMEOUT_MS = 180_000;
const PROBE_INTERVAL_MS = 5_000;

function wrangler(directory: string, args: readonly string[], artifact?: string) {
  const config = artifact
    ? resolve(artifact, directory, "wrangler.json")
    : resolve(ROOT, directory, "wrangler.jsonc");
  const result = spawnSync("pnpm", ["exec", "wrangler", ...args, "--config", config], {
    cwd: resolve(ROOT, "tooling/release"),
    stdio: "inherit",
  });
  if (result.status !== 0)
    throw new Error(`wrangler ${args.join(" ")} failed in ${directory} (exit ${result.status})`);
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

async function probesMatch(env: ReleaseEnvironment, sha: string) {
  const matches = await Promise.all(
    TARGETS.map((target) => probeSha(target.probe(ORIGINS[env]), sha)),
  );
  return matches.every(Boolean);
}

async function verifyPublic(env: ReleaseEnvironment, sha: string) {
  if (!(await probesMatch(env, sha))) {
    throw new Error(`Public ${env} probes disagree with Worker release metadata`);
  }
}

async function confirmEmpty(env: ReleaseEnvironment) {
  const statuses = await Promise.all(
    TARGETS.map(async (target) => {
      const response = await requestPublic(target.probe(ORIGINS[env]));
      await response.body?.cancel();
      return response.status;
    }),
  );
  if (!statuses.every((status) => status === 404)) {
    throw new Error(`Could not confirm empty ${env} from the public origins`);
  }
}

async function productionSnapshot(
  token?: string,
): Promise<{ snapshot: BaselineSnapshot; deployments: Deployments | null }> {
  const [baseline, deployments] = await Promise.all([
    readBaseline(token),
    readDeployments("production", token),
  ]);
  const identity = fingerprint({ account: accountId(), record: baseline.revision, deployments });
  let snapshot: BaselineSnapshot;
  if (!deployments) {
    if (baseline.status !== "missing") {
      throw new Error("Production Workers are absent but a baseline record exists");
    }
    await confirmEmpty("production");
    snapshot = { status: "empty", sha: null, token: identity };
  } else if (
    baseline.status === "verified" &&
    sameDeployments(baseline.record.deployments, deployments) &&
    (await probesMatch("production", baseline.record.sha))
  ) {
    snapshot = { status: "verified", sha: baseline.record.sha, token: identity };
  } else {
    const sha = await workerReleaseSha("production", versionsOf(deployments), token);
    await verifyPublic("production", sha);
    await smoke(ORIGINS.production);
    snapshot = { status: "reconcile", sha, token: identity };
  }

  const [recordAfter, deploymentsAfter] = await Promise.all([
    readBaseline(token),
    readDeployments("production", token),
  ]);
  if (
    baseline.revision !== recordAfter.revision ||
    !sameDeployments(deployments, deploymentsAfter)
  ) {
    throw new Error("Production changed while its baseline was being observed");
  }
  return { snapshot, deployments };
}

async function requireDeployments(env: ReleaseEnvironment, token?: string): Promise<Deployments> {
  const deployments = await readDeployments(env, token);
  if (!deployments) throw new Error(`Could not identify active Worker deployments in ${env}`);
  return deployments;
}

async function verifyRelease(
  env: ReleaseEnvironment,
  sha: string,
  deployments: Deployments,
): Promise<Baseline> {
  const origins = ORIGINS[env];
  await Promise.all(TARGETS.map((target) => waitForSha(target.probe(origins), sha)));
  await smoke(origins);
  if (!sameDeployments(deployments, await requireDeployments(env))) {
    throw new Error(`Active Worker deployments changed during ${env} verification`);
  }
  summary(`- ${env} smoke passed`);
  return { schema: 2, sha, deployments };
}

async function verifyPromotion(
  env: ReleaseEnvironment,
  authorization: Authorization,
  stagedToken?: string,
) {
  const token = process.env["CLOUDFLARE_RELEASE_READ_TOKEN"];
  if (!token)
    throw new Error("A read-only Cloudflare release token is required to recheck production");
  if (env === "production") {
    const initial = await requireDeployments("staging", token);
    await verifyPublic("staging", authorization.plan.candidate);
    if (
      stagedToken !== fingerprint({ authorization, deployments: initial }) ||
      !sameDeployments(initial, await requireDeployments("staging", token))
    ) {
      throw new Error("The verified staging deployment changed. Run a fresh release.");
    }
  }
  const { snapshot, deployments } = await productionSnapshot(token);
  if (fingerprint(snapshot) !== fingerprint(authorization.plan.baseline)) {
    throw new Error("The production baseline changed. Run a fresh release plan.");
  }
  summary(`- Production baseline confirmed: ${snapshot.status} at ${snapshot.sha ?? "empty"}`);
  return { snapshot, deployments };
}

async function recordProduction(env: ReleaseEnvironment, verified: Baseline) {
  if (env !== "production") return;
  await writeBaseline(verified);
  summary(`- Recorded production baseline ${verified.sha}`);
}

function activateVersion(
  env: ReleaseEnvironment,
  target: Target,
  version: string,
  message: string,
) {
  wrangler(target.directory, [
    "rollback",
    version,
    "--env",
    env,
    "--name",
    workerName(target.name, env),
    "--yes",
    "--message",
    message,
  ]);
}

async function verifyVersionSet(env: ReleaseEnvironment, set: VerifiedVersions) {
  const deployments = await requireDeployments(env);
  if (!sameVersions(set.versions, versionsOf(deployments))) {
    throw new Error(`The requested Worker version set is not active in ${env}`);
  }
  return verifyRelease(env, set.sha, deployments);
}

async function restoreWorkers(
  env: ReleaseEnvironment,
  attempted: readonly Target[],
  previous: VerifiedVersions | null,
  message: string,
) {
  if (!previous) {
    summary(`- No verified ${env} Worker versions to restore`);
    return false;
  }
  for (const target of attempted.toReversed()) {
    try {
      activateVersion(env, target, previous.versions[target.name], message);
    } catch (error) {
      summary(
        `- ${target.name} could not be restored: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  try {
    const verified = await verifyVersionSet(env, previous);
    summary(`- ${env} restoration verified at ${previous.sha}`);
    await recordProduction(env, verified);
    return true;
  } catch (error) {
    summary(
      `- ${env} restoration could not be verified: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

async function prepareRollbackRecord(
  env: ReleaseEnvironment,
  deployments: Deployments | null,
  token: string,
): Promise<RollbackRecord> {
  const record = await readRollbackRecord(env, token);
  if (record?.restoring) throw new Error(`Complete the pending ${env} rollback before deploying`);
  if (!deployments) {
    if (record?.active)
      throw new Error(`Verified ${env} Workers are missing. Recover them before deploying.`);
    if (env === "staging") await confirmEmpty(env);
  } else if (record && !record.active) {
    throw new Error(
      `The first ${env} deployment left Worker versions without a verified release. Recover them before deploying.`,
    );
  } else if (record?.active && !sameVersions(record.active.versions, versionsOf(deployments))) {
    throw new Error(
      `Active ${env} Worker versions differ from the verified rollback record. Recover them before deploying.`,
    );
  }

  let prepared = record;
  if (!prepared) {
    let active: VerifiedVersions | null = null;
    if (deployments) {
      // Legacy records identify only the active release. Verify all three Workers before capturing it.
      const versions = versionsOf(deployments);
      const sha = await workerReleaseSha(env, versions, token);
      await verifyPublic(env, sha);
      if (env === "staging") await smoke(ORIGINS[env]);
      active = { sha, versions };
    }
    const empty = { schema: 1 as const, active: null, previous: null, restoring: null };
    prepared = active ? { ...empty, active } : empty;
    if (!sameDeployments(deployments, await readDeployments(env, token))) {
      throw new Error(`Active Worker deployments changed while preparing ${env} rollback`);
    }
    // An empty record distinguishes a first deployment interrupted before verification from legacy state.
    await writeRollbackRecord(env, prepared);
  }
  if (!sameDeployments(deployments, await readDeployments(env, token))) {
    throw new Error(`Active Worker deployments changed while preparing ${env} rollback`);
  }
  return prepared;
}

async function deploy(
  env: ReleaseEnvironment,
  sha: string,
  release: string,
  artifact: string,
  authorization: Authorization,
  stagedToken?: string,
) {
  const origins = ORIGINS[env];
  const identity = authorization.artifact;
  const token = process.env["CLOUDFLARE_RELEASE_READ_TOKEN"];
  if (!token) throw new Error("A read-only Cloudflare release token is required");
  const production = await verifyPromotion(env, authorization, stagedToken);
  const deployments =
    env === "production" ? production.deployments : await readDeployments(env, token);
  const record = await prepareRollbackRecord(env, deployments, token);
  if (env === "production" && production.snapshot.status === "reconcile" && deployments) {
    await recordProduction(env, { schema: 2, sha: production.snapshot.sha, deployments });
    if (!sameDeployments(deployments, await readDeployments(env, token))) {
      throw new Error("Production changed during reconciliation. Run a fresh release plan.");
    }
  }
  const previous = record.active;
  summary(`## Release ${release} of ${sha} to ${env}`);
  summary(`- Verified artifact ${identity.id} (SHA-256 ${identity.digest})`);
  for (const [name, version] of Object.entries(previous?.versions ?? {})) {
    summary(`- ${name} before: ${version}`);
  }

  wrangler(
    MIGRATIONS_DIRECTORY,
    ["d1", "migrations", "apply", "DB", "--remote", "--env", env],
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
          workerName(target.name, env),
          ...vars,
        ],
        artifact,
      );
      await waitForSha(target.probe(origins), sha);
      summary(`- ${target.name} live at ${target.probe(origins)}`);
    }
    verified = await verifyRelease(env, sha, await requireDeployments(env));
    for (const [target, deployment] of Object.entries(verified.deployments)) {
      summary(`- ${target} verified deployment: ${deployment.id} (version ${deployment.version})`);
    }
  } catch (error) {
    summary(`- FAILED: ${error instanceof Error ? error.message : String(error)}`);
    await restoreWorkers(env, deployed, previous, `Automatic rollback of release ${release}`);
    throw error;
  }
  try {
    await writeRollbackRecord(env, {
      schema: 1,
      active: { sha, versions: versionsOf(verified.deployments) },
      previous: previous?.sha === sha ? record.previous : previous,
      restoring: null,
    });
    await recordProduction(env, verified);
  } catch (error) {
    throw new Error(
      `Release ${sha} passed ${env} smoke and is live. Check the release records before retrying promotion.`,
      { cause: error },
    );
  }
  if (env === "staging") {
    const staged = fingerprint({ authorization, deployments: verified.deployments });
    setOutput("staged", staged);
  }
}

async function workerReleaseSha(env: ReleaseEnvironment, versions: Versions, token?: string) {
  const [relay, server] = await Promise.all([
    workerSha(env, "relay", versions.relay, token),
    workerSha(env, "server", versions.server, token),
  ]);
  if (relay !== server) {
    throw new Error("Active Relay and API Worker versions do not belong to the same release");
  }
  return relay;
}

async function rollback(env: ReleaseEnvironment) {
  const record = await readRollbackRecord(env);
  if (!record?.active) throw new Error(`No prior verified ${env} Worker set is recorded`);
  const deployments = await requireDeployments(env);
  const initial = versionsOf(deployments);
  const active = sameVersions(record.active.versions, initial);
  const destination = record.restoring ?? (active ? "previous" : "active");
  const targetSet = record[destination];
  if (!targetSet) throw new Error(`No prior verified ${env} Worker set is recorded`);

  if (!record.restoring) {
    // Save the exact intent before changing traffic. A retry after interruption follows
    // the same target even when some or all of its Worker versions are already active.
    await writeRollbackRecord(env, { ...record, restoring: destination });
  }
  const attempted: Target[] = [];
  let verified: Baseline;
  try {
    for (const target of TARGETS.toReversed()) {
      const version = targetSet.versions[target.name];
      if (initial[target.name] === version) continue;
      attempted.push(target);
      activateVersion(env, target, version, "Manual rollback");
      summary(`- ${target.name} restored version ${version} in ${env}`);
    }
    verified = await verifyVersionSet(env, targetSet);
  } catch (error) {
    if (destination === "previous") {
      const restored = await restoreWorkers(
        env,
        record.restoring ? TARGETS.toReversed() : attempted,
        record.active,
        "Restoring Workers after failed manual rollback",
      );
      if (restored) await writeRollbackRecord(env, { ...record, restoring: null });
    }
    throw error;
  }
  try {
    await writeRollbackRecord(env, {
      schema: 1,
      active: targetSet,
      previous: destination === "previous" ? null : record.previous,
      restoring: null,
    });
    await recordProduction(env, verified);
  } catch (error) {
    const message = `Rollback to ${verified.sha} passed smoke and is live. The release record write could not be confirmed. Check the release records before retrying rollback.`;
    summary(`- ${message}`);
    throw new Error(message, { cause: error });
  }
}

function setOutput(name: string, value: string) {
  const file = process.env["GITHUB_OUTPUT"];
  if (file) appendFileSync(file, `${name}=${value}\n`);
  else console.log(value);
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
      authorization: { type: "string" },
      staged: { type: "string" },
    },
  });
  const command = positionals[0];
  const path = z.string().min(1);
  switch (command) {
    case "authorize": {
      // Inputs come from the release workflow's plan, build, and native job results.
      const plan: unknown = JSON.parse(process.env["RELEASE_PLAN"] ?? "null");
      const jobs: unknown = JSON.parse(process.env["RELEASE_CHECK_RESULTS"] ?? "null");
      const authorization = authorize(plan, jobs, {
        id: githubIdSchema.parse(values["artifact-id"]),
        digest: digestSchema.parse(values.digest),
        attempt: githubIdSchema.parse(values["build-attempt"]),
      });
      setOutput("authorization", JSON.stringify(authorization));
      return;
    }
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
      await withVerifiedArtifact(archive, digest, sha, attempt, (directory) => {
        const authorization = readAuthorization(values.authorization, sha, release, {
          id,
          digest,
          attempt,
        });
        return deploy(env, sha, release, directory, authorization, values.staged);
      });
      return;
    }
    case "rollback":
      await rollback(releaseEnvironmentSchema.parse(values.env));
      return;
    case "baseline":
      if (values.env !== "production") throw new Error("The baseline query is for production");
      console.log(JSON.stringify((await productionSnapshot()).snapshot));
      return;
    default:
      throw new Error(
        "usage: cli.ts <authorize|pack-artifact|verify-artifact|deploy|rollback|baseline>",
      );
  }
}

await main();
