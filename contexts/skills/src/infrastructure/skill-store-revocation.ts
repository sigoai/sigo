import { randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type {
  AffectedRevocationSkill,
  CascadeRevocationPreview,
  CascadeRevocationResult,
  SkillVersionRecord,
} from "../contract.ts";
import { rowToVersion, type StoredSkillRow } from "./skill-store-records.ts";

export interface SkillRevocationMethods {
  previewCascadeRevocation(
    rootSkillId: string,
    rootVersionId?: string,
    exec?: SqliteExecutor,
  ): CascadeRevocationPreview | undefined;
  executeCascadeRevocation(
    input: {
      readonly rootSkillId: string;
      readonly rootVersionId?: string | undefined;
      readonly reason: string;
      readonly now: number;
    },
    exec?: SqliteExecutor,
  ): CascadeRevocationResult | undefined;
}

export function createSkillRevocationMethods(
  sqlite: SqliteStore,
  getSkillById: (skillId: string, exec?: SqliteExecutor) => StoredSkillRow | undefined,
  getVersionById: (versionId: string, exec?: SqliteExecutor) => SkillVersionRecord | undefined,
): SkillRevocationMethods {
  function execOf(exec?: SqliteExecutor): SqliteExecutor {
    return exec ?? sqlite;
  }

  function computeRevocationPlan(
    rootSkillId: string,
    rootVersionId: string | undefined,
    db: SqliteExecutor,
  ):
    | {
        readonly preview: CascadeRevocationPreview;
        readonly versionsToRevoke: readonly string[];
      }
    | undefined {
    const rootSkill = getSkillById(rootSkillId, db);
    if (!rootSkill) return undefined;

    const allVersions = db
      .all("SELECT * FROM skill_versions ORDER BY version_number ASC")
      .map(rowToVersion);

    const versionsBySkill = new Map<string, SkillVersionRecord[]>();
    for (const version of allVersions) {
      const list = versionsBySkill.get(version.skillId);
      if (list) list.push(version);
      else versionsBySkill.set(version.skillId, [version]);
    }

    const revokedVersionIds = new Set<string>();
    const affectedDepth = new Map<string, number>();
    const queue: Array<{ skillId: string; versionId?: string; depth: number }> = [];

    const rootVersions = versionsBySkill.get(rootSkillId) ?? [];
    if (rootVersionId) {
      const target = rootVersions.find((v) => v.id === rootVersionId);
      if (!target) return undefined;
      // Revoke the target version and all later versions of the root skill built on top of it.
      for (const v of rootVersions) {
        if (v.versionNumber >= target.versionNumber && v.revokedAt === undefined) {
          revokedVersionIds.add(v.id);
          queue.push({ skillId: rootSkillId, versionId: v.id, depth: 0 });
        }
      }
    } else {
      // Revoke all tainted versions of the root skill (or all versions if none explicitly flagged).
      const taintedRootVersions = rootVersions.filter(
        (v) => v.tainted && v.revokedAt === undefined,
      );
      const targets =
        taintedRootVersions.length > 0
          ? taintedRootVersions
          : rootVersions.filter((v) => v.revokedAt === undefined);
      for (const v of targets) {
        revokedVersionIds.add(v.id);
        queue.push({ skillId: rootSkillId, versionId: v.id, depth: 0 });
      }
    }
    affectedDepth.set(rootSkillId, 0);

    // BFS across derived_from_skill_id / derived_from_version_id and subsequent parent_version_id links.
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) break;

      for (const candidate of allVersions) {
        if (candidate.revokedAt !== undefined || revokedVersionIds.has(candidate.id)) continue;

        const derivedFromCurrentVersion =
          current.versionId !== undefined &&
          (candidate.derivedFromVersionId === current.versionId ||
            candidate.parentVersionId === current.versionId);

        const derivedFromCurrentSkill =
          candidate.derivedFromSkillId === current.skillId &&
          (candidate.derivedFromVersionId === undefined ||
            revokedVersionIds.has(candidate.derivedFromVersionId));

        if (!derivedFromCurrentVersion && !derivedFromCurrentSkill) continue;

        revokedVersionIds.add(candidate.id);
        const nextDepth = candidate.skillId === current.skillId ? current.depth : current.depth + 1;
        const prevDepth = affectedDepth.get(candidate.skillId);
        if (prevDepth === undefined || nextDepth < prevDepth) {
          affectedDepth.set(candidate.skillId, nextDepth);
        }
        queue.push({ skillId: candidate.skillId, versionId: candidate.id, depth: nextDepth });
      }
    }

    const affectedSkills: AffectedRevocationSkill[] = [];
    for (const [skillId, depth] of affectedDepth.entries()) {
      const skill = getSkillById(skillId, db);
      if (!skill || !skill.activeVersionId) continue;
      const skillVersions = versionsBySkill.get(skillId) ?? [];
      // Only include skills whose active version or at least one unrevoked version is impacted.
      const hasImpacted = skillVersions.some((v) => revokedVersionIds.has(v.id));
      if (!hasImpacted) continue;

      // Find the latest clean (non-revoked, non-tainted) ancestor version to revert to.
      const revertTarget = skillVersions
        .toReversed()
        .find((v) => v.revokedAt === undefined && !revokedVersionIds.has(v.id) && !v.tainted);

      affectedSkills.push({
        skillId: skill.id,
        slug: skill.slug,
        name: skill.name,
        currentVersionId: skill.activeVersionId,
        currentVersionNumber: skill.activeVersionNumber,
        action: revertTarget ? "revert" : "disable",
        ...(revertTarget !== undefined && {
          revertToVersionId: revertTarget.id,
          revertToVersionNumber: revertTarget.versionNumber,
        }),
        depth,
        ...(skill.taintSource !== undefined && { taintSource: skill.taintSource }),
      });
    }

    affectedSkills.sort((a, b) => a.depth - b.depth || a.slug.localeCompare(b.slug));

    return {
      preview: {
        rootSkillId: rootSkill.id,
        rootSlug: rootSkill.slug,
        ...(rootVersionId !== undefined && { rootVersionId }),
        affectedSkills,
        totalAffected: affectedSkills.length,
      },
      versionsToRevoke: [...revokedVersionIds],
    };
  }

  function previewCascadeRevocation(
    rootSkillId: string,
    rootVersionId?: string,
    exec?: SqliteExecutor,
  ): CascadeRevocationPreview | undefined {
    return computeRevocationPlan(rootSkillId, rootVersionId, execOf(exec))?.preview;
  }

  function executeCascadeRevocation(
    input: {
      readonly rootSkillId: string;
      readonly rootVersionId?: string | undefined;
      readonly reason: string;
      readonly now: number;
    },
    exec?: SqliteExecutor,
  ): CascadeRevocationResult | undefined {
    const runTx = (tx: SqliteExecutor): CascadeRevocationResult | undefined => {
      const plan = computeRevocationPlan(input.rootSkillId, input.rootVersionId, tx);
      if (!plan) return undefined;

      const revocationId = `rev_${randomUUID().slice(0, 12)}`;
      for (const versionId of plan.versionsToRevoke) {
        tx.run(
          "UPDATE skill_versions SET revoked_at = ?, revocation_id = ? WHERE id = ?",
          input.now,
          revocationId,
          versionId,
        );
      }

      let revertedCount = 0;
      let disabledCount = 0;
      for (const affected of plan.preview.affectedSkills) {
        if (affected.action === "revert" && affected.revertToVersionId) {
          const cleanVersion = getVersionById(affected.revertToVersionId, tx);
          if (cleanVersion) {
            tx.run(
              `UPDATE skill_skills
               SET name = ?, description = ?, user_authored_description = ?,
                   source_kind = ?, tainted = ?, taint_source = ?,
                   active_version_id = ?, active_version_number = ?, updated_at = ?
               WHERE id = ?`,
              cleanVersion.name,
              cleanVersion.description,
              cleanVersion.userAuthoredDescription ? 1 : 0,
              cleanVersion.sourceKind,
              cleanVersion.tainted ? 1 : 0,
              cleanVersion.taintSource ?? null,
              cleanVersion.id,
              cleanVersion.versionNumber,
              input.now,
              affected.skillId,
            );
            revertedCount += 1;
            continue;
          }
        }

        // No clean ancestor exists: disable the skill so it is removed from disk and catalog.
        tx.run(
          "UPDATE skill_skills SET enabled = 0, updated_at = ? WHERE id = ?",
          input.now,
          affected.skillId,
        );
        disabledCount += 1;
      }

      tx.run(
        `INSERT INTO skill_revocations (id, root_skill_id, root_version_id, reason, affected_json, executed_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        revocationId,
        plan.preview.rootSkillId,
        plan.preview.rootVersionId ?? null,
        input.reason,
        JSON.stringify(plan.preview.affectedSkills),
        input.now,
      );

      return {
        revocationId,
        rootSkillId: plan.preview.rootSkillId,
        rootSlug: plan.preview.rootSlug,
        revertedCount,
        disabledCount,
        affectedSkills: plan.preview.affectedSkills,
        executedAt: input.now,
      };
    };

    if (exec) return runTx(exec);
    return sqlite.transaction((tx) => runTx(tx));
  }

  return { previewCascadeRevocation, executeCascadeRevocation };
}
