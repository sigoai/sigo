// Manual rollback of a recorded, verified Worker version set.
import {
  readRollbackRecord,
  sameVersions,
  versionsOf,
  writeRollbackRecord,
  type Baseline,
} from "./baseline.ts";
import { requireWorkspaceIsolation } from "./cloudflare.ts";
import { activateVersion, restoreWorkers } from "./deploy.ts";
import { requireDeployments } from "./deployments.ts";
import { summary } from "./output.ts";
import { describeShas, TARGETS, type ReleaseEnvironment, type Target } from "./plan.ts";
import { recordProduction, verifyRelease } from "./production.ts";

export async function rollback(env: ReleaseEnvironment) {
  const record = await readRollbackRecord(env);
  if (!record?.active) throw new Error(`No prior verified ${env} Worker set is recorded`);
  const deployments = await requireDeployments(env);
  const initial = versionsOf(deployments);
  const active = sameVersions(record.active.versions, initial);
  const destination = record.restoring ?? (active ? "previous" : "active");
  const targetSet = record[destination];
  if (!targetSet) throw new Error(`No prior verified ${env} Worker set is recorded`);

  if (initial.server !== targetSet.versions.server)
    await requireWorkspaceIsolation(env, targetSet.versions.server);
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
    verified = await verifyRelease(env, targetSet);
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
      schema: 2,
      active: targetSet,
      previous: destination === "previous" ? null : record.previous,
      restoring: null,
    });
    await recordProduction(env, verified);
  } catch (error) {
    const message = `Rollback to ${describeShas(verified.shas)} passed smoke and is live. The release record write could not be confirmed. Check the release records before retrying rollback.`;
    summary(`- ${message}`);
    throw new Error(message, { cause: error });
  }
}
