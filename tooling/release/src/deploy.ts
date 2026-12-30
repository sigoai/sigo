// Deployment, automatic rollback, and rollback-record preparation for the official Service release.
import { fingerprint, type Authorization } from "./authorization.ts";
import {
  readRollbackRecord,
  sameDeployments,
  sameVersions,
  versionsOf,
  versionsSchema,
  writeRollbackRecord,
  type Baseline,
  type RollbackRecord,
  type VerifiedVersions,
  type Versions,
} from "./baseline.ts";
import {
  requireWorkspaceIsolation,
  requireWorkspaceCoverage,
  readDeployments,
  workerName,
  type Deployments,
} from "./cloudflare.ts";
import { observeShas } from "./deployments.ts";
import { summary, setOutput } from "./output.ts";
import {
  describeShas,
  MIGRATIONS_DIRECTORY,
  ORIGINS,
  TARGETS,
  type ReleaseEnvironment,
  type Shas,
  type Target,
} from "./plan.ts";
import { confirmEmpty, waitForSha } from "./probes.ts";
import { recordProduction, verifyPromotion, verifyRelease } from "./production.ts";
import { smoke } from "./smoke.ts";
import { requireWorkspaceDrills } from "./workspace-drills.ts";
import { deployWorker, wrangler } from "./wrangler.ts";

export function activateVersion(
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

export async function restoreWorkers(
  env: ReleaseEnvironment,
  attempted: readonly Target[],
  previous: VerifiedVersions | null,
  message: string,
) {
  if (!previous) {
    summary(`- No verified ${env} Worker versions to restore`);
    return false;
  }
  if (attempted.some((target) => target.name === "server"))
    await requireWorkspaceIsolation(env, previous.versions.server);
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
    const verified = await verifyRelease(env, previous);
    summary(`- ${env} restoration verified at ${describeShas(previous.shas)}`);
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
      const shas = await observeShas(env, versions, token);
      if (env === "staging") await smoke(ORIGINS[env]);
      active = { shas, versions };
    }
    const empty = { schema: 2 as const, active: null, previous: null, restoring: null };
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

export async function deploy(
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
  const { units } = authorization.plan;
  const targets = TARGETS.filter(({ unit }) => units.includes(unit));
  const production = await verifyPromotion(env, authorization, stagedToken);
  const deployments =
    env === "production" ? production.deployments : await readDeployments(env, token);
  if (!deployments && targets.length < TARGETS.length)
    throw new Error(`The first ${env} release has to include the Service and Web`);
  if (authorization.plan.skipWorkspaceDrillsFor === sha) {
    summary(`- Manual release exception for ${sha} in ${env}: Workspace recovery drills skipped.`);
  } else {
    await requireWorkspaceDrills(sha, token);
  }
  const record = await prepareRollbackRecord(env, deployments, token);
  if (env === "production" && production.snapshot.status === "reconcile" && deployments) {
    await recordProduction(env, { schema: 3, shas: production.snapshot.shas, deployments });
    if (!sameDeployments(deployments, await readDeployments(env, token))) {
      throw new Error("Production changed during reconciliation. Run a fresh release plan.");
    }
  }
  const previous = record.active;
  summary(`## Release ${release} of ${sha} to ${env} (${units.join(", ")})`);
  summary(`- Verified artifact ${identity.id} (SHA-256 ${identity.digest})`);
  for (const [name, version] of Object.entries(previous?.versions ?? {})) {
    summary(`- ${name} before: ${version}`);
  }

  if (units.includes("service")) {
    await requireWorkspaceCoverage(env, token);
    wrangler(
      MIGRATIONS_DIRECTORY,
      ["d1", "migrations", "apply", "DB", "--remote", "--env", env],
      artifact,
    );
    summary("- D1 migrations applied");
  }

  const deployed: Target[] = [];
  // A unit outside this release keeps the version and the commit it has.
  const versions: Partial<Versions> = { ...previous?.versions };
  const shas: Shas = {
    ...(previous?.shas ?? { service: sha, web: sha }),
    ...Object.fromEntries(units.map((unit) => [unit, sha])),
  };
  let verified: Baseline;
  try {
    for (const target of targets) {
      deployed.push(target);
      versions[target.name] = deployWorker(target, env, sha, release, artifact);
      await waitForSha(target.probe(origins), sha);
      summary(`- ${target.name} live at ${target.probe(origins)}`);
    }
    verified = await verifyRelease(env, { shas, versions: versionsSchema.parse(versions) }, token);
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
      schema: 2,
      active: { shas, versions: versionsOf(verified.deployments) },
      previous:
        previous && describeShas(previous.shas) === describeShas(shas) ? record.previous : previous,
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
