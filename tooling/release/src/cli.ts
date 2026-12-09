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
  authorize,
  fingerprint,
  readAuthorization,
  type Authorization,
  type BaselineSnapshot,
} from "./authorization.ts";
import {
  readBaseline,
  sameDeployments,
  sameVersions,
  versionsOf,
  writeBaseline,
  type Baseline,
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
  readActiveVersion,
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
        ["deployments", "status", "--json", "--env", env, "--name", workerName(target.name, env)],
        true,
      ),
    );
  } catch {
    // The deployment may not exist yet, or its status could not be read.
    return undefined;
  }
}

function activeVersions(env: ReleaseEnvironment): Partial<Record<TargetName, string>> {
  return Object.fromEntries(TARGETS.map((target) => [target.name, activeVersion(target, env)]));
}

function completeVersions(env: ReleaseEnvironment): Versions {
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
    const statuses = await Promise.all(
      TARGETS.map(async (target) => {
        const response = await requestPublic(target.probe(ORIGINS.production));
        await response.body?.cancel();
        return response.status;
      }),
    );
    if (!statuses.every((status) => status === 404)) {
      throw new Error("Could not confirm empty production from the public origins");
    }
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
): Promise<Deployments | null> {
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
  if (env === "production" && snapshot.status === "reconcile" && deployments) {
    await recordProduction(env, { schema: 2, sha: snapshot.sha, deployments });
    if (!sameDeployments(deployments, await requireDeployments(env, token))) {
      throw new Error("Production changed during reconciliation. Run a fresh release plan.");
    }
  }
  summary(`- Production baseline confirmed: ${snapshot.status} at ${snapshot.sha ?? "empty"}`);
  return deployments;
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
        workerName(target.name, env),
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
    const sha = await workerReleaseSha(env, restored);
    const deployments = await requireDeployments(env);
    if (!sameVersions(restored, versionsOf(deployments))) {
      throw new Error("Active Worker versions changed during restoration verification");
    }
    const verified = await verifyRelease(env, sha, deployments);
    summary(`- ${env} restoration verified at ${sha}`);
    await recordProduction(env, verified);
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
  authorization: Authorization,
  stagedToken?: string,
) {
  const origins = ORIGINS[env];
  const identity = authorization.artifact;
  const priorStagingVersions = env === "staging" ? activeVersions(env) : {};
  const production = await verifyPromotion(env, authorization, stagedToken);
  const previous =
    env === "production" && production ? versionsOf(production) : priorStagingVersions;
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
          workerName(target.name, env),
          ...vars,
        ],
        false,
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
  await recordProduction(env, verified);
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
        workerName(target.name, env),
        "--yes",
        "--message",
        "Manual rollback",
      ]);
      summary(`- ${target.name} rolled back to its previous version in ${env}`);
    }
    const deployments = await requireDeployments(env);
    verified = await verifyRelease(
      env,
      await workerReleaseSha(env, versionsOf(deployments)),
      deployments,
    );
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
