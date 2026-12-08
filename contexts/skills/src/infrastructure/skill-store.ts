import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteRow, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  skillCreatorSchema,
  skillReferenceFileSchema,
  skillSourceKindSchema,
  type AffectedRevocationSkill,
  type CascadeRevocationPreview,
  type CascadeRevocationResult,
  type SkillCreator,
  type SkillReferenceFile,
  type SkillSourceKind,
  type SkillVersionRecord,
} from "../contract.ts";

/** Persisted row projection for one mutable Skill aggregate header in `skill_skills`. */
export interface StoredSkillRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly userAuthoredDescription: boolean;
  readonly sourceKind: SkillSourceKind;
  readonly tainted: boolean;
  readonly taintSource?: string | undefined;
  readonly forkedFromOfficialSlug?: string | undefined;
  readonly enabled: boolean;
  readonly activeVersionId?: string | undefined;
  readonly activeVersionNumber: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Input for creating or appending a new immutable `SkillVersion` row. */
export interface CommitSkillVersionInput {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly userAuthoredDescription: boolean;
  readonly skillMarkdown: string;
  readonly references: readonly SkillReferenceFile[];
  readonly sourceKind: SkillSourceKind;
  readonly tainted: boolean;
  readonly taintSource?: string | undefined;
  readonly forkedFromOfficialSlug?: string | undefined;
  readonly originTurnId?: string | undefined;
  readonly derivedFromSkillId?: string | undefined;
  readonly derivedFromVersionId?: string | undefined;
  readonly createdBy: SkillCreator;
  readonly enabled?: boolean | undefined;
  readonly now: number;
}

export interface CommitSkillVersionResult {
  readonly skill: StoredSkillRow;
  readonly version: SkillVersionRecord;
  readonly created: boolean;
}

export interface BotSkillBindingRow {
  readonly botId: string;
  readonly skillRef: string;
  readonly enabled: boolean;
  readonly updatedAt: number;
}

export interface SkillStore {
  readonly sqlite: SqliteStore;
  listSkills(exec?: SqliteExecutor): StoredSkillRow[];
  getSkillById(skillId: string, exec?: SqliteExecutor): StoredSkillRow | undefined;
  getSkillBySlug(slug: string, exec?: SqliteExecutor): StoredSkillRow | undefined;
  getVersionById(versionId: string, exec?: SqliteExecutor): SkillVersionRecord | undefined;
  listVersions(skillId: string, exec?: SqliteExecutor): SkillVersionRecord[];
  commitSkillVersion(
    input: CommitSkillVersionInput,
    exec?: SqliteExecutor,
  ): CommitSkillVersionResult;
  setSkillEnabled(
    skillId: string,
    enabled: boolean,
    now: number,
    exec?: SqliteExecutor,
  ): StoredSkillRow | undefined;
  deleteSkill(skillId: string, exec?: SqliteExecutor): boolean;
  setBotBinding(
    botId: string,
    skillRef: string,
    enabled: boolean,
    now: number,
    exec?: SqliteExecutor,
  ): void;
  listBotBindings(botId: string, exec?: SqliteExecutor): BotSkillBindingRow[];
  deleteBotBindings(botId: string, exec?: SqliteExecutor): void;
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

const referencesArraySchema = z.array(skillReferenceFileSchema);

function computeContentSha256(
  skillMarkdown: string,
  references: readonly SkillReferenceFile[],
): string {
  const hash = createHash("sha256");
  hash.update("SKILL.md\0");
  hash.update(skillMarkdown);
  const sorted = [...references].sort((a, b) => a.path.localeCompare(b.path));
  for (const ref of sorted) {
    hash.update("\0REF\0");
    hash.update(ref.path);
    hash.update("\0");
    hash.update(ref.content);
  }
  return hash.digest("hex");
}

function withReferenceHashes(references: readonly SkillReferenceFile[]): SkillReferenceFile[] {
  return references.map((ref) => ({
    path: ref.path,
    content: ref.content,
    sha256: ref.sha256 ?? createHash("sha256").update(ref.content).digest("hex"),
  }));
}

function rowToStoredSkill(row: SqliteRow): StoredSkillRow {
  const sourceKindParsed = skillSourceKindSchema.safeParse(row["source_kind"]);
  const sourceKind: SkillSourceKind = sourceKindParsed.success ? sourceKindParsed.data : "user";
  return {
    id: String(row["id"]),
    slug: String(row["slug"]),
    name: String(row["name"]),
    description: String(row["description"]),
    userAuthoredDescription: Number(row["user_authored_description"]) !== 0,
    sourceKind,
    tainted: Number(row["tainted"]) !== 0,
    ...(typeof row["taint_source"] === "string" &&
      row["taint_source"].length > 0 && { taintSource: row["taint_source"] }),
    ...(typeof row["forked_from_official_slug"] === "string" &&
      row["forked_from_official_slug"].length > 0 && {
        forkedFromOfficialSlug: row["forked_from_official_slug"],
      }),
    enabled: Number(row["enabled"]) !== 0,
    ...(typeof row["active_version_id"] === "string" &&
      row["active_version_id"].length > 0 && { activeVersionId: row["active_version_id"] }),
    activeVersionNumber: Number(row["active_version_number"] ?? 0),
    createdAt: Number(row["created_at"]),
    updatedAt: Number(row["updated_at"]),
  };
}

function rowToVersion(row: SqliteRow): SkillVersionRecord {
  const sourceKindParsed = skillSourceKindSchema.safeParse(row["source_kind"]);
  const sourceKind: SkillSourceKind = sourceKindParsed.success ? sourceKindParsed.data : "user";
  const creatorParsed = skillCreatorSchema.safeParse(row["created_by"]);
  const createdBy: SkillCreator = creatorParsed.success ? creatorParsed.data : "user";
  let references: SkillReferenceFile[] = [];
  if (typeof row["references_json"] === "string") {
    try {
      const parsed = referencesArraySchema.safeParse(JSON.parse(row["references_json"]));
      if (parsed.success) references = parsed.data;
    } catch {
      // Malformed JSON degrades safely to empty references list.
    }
  }
  return {
    id: String(row["id"]),
    skillId: String(row["skill_id"]),
    versionNumber: Number(row["version_number"]),
    contentSha256: String(row["content_sha256"]),
    name: String(row["name"]),
    description: String(row["description"]),
    userAuthoredDescription: Number(row["user_authored_description"]) !== 0,
    skillMarkdown: String(row["skill_markdown"]),
    references,
    sourceKind,
    tainted: Number(row["tainted"]) !== 0,
    ...(typeof row["taint_source"] === "string" &&
      row["taint_source"].length > 0 && { taintSource: row["taint_source"] }),
    ...(typeof row["origin_turn_id"] === "string" &&
      row["origin_turn_id"].length > 0 && { originTurnId: row["origin_turn_id"] }),
    ...(typeof row["parent_version_id"] === "string" &&
      row["parent_version_id"].length > 0 && { parentVersionId: row["parent_version_id"] }),
    ...(typeof row["derived_from_skill_id"] === "string" &&
      row["derived_from_skill_id"].length > 0 && {
        derivedFromSkillId: row["derived_from_skill_id"],
      }),
    ...(typeof row["derived_from_version_id"] === "string" &&
      row["derived_from_version_id"].length > 0 && {
        derivedFromVersionId: row["derived_from_version_id"],
      }),
    createdBy,
    createdAt: Number(row["created_at"]),
    ...(typeof row["revoked_at"] === "number" && { revokedAt: row["revoked_at"] }),
    ...(typeof row["revocation_id"] === "string" &&
      row["revocation_id"].length > 0 && { revocationId: row["revocation_id"] }),
  };
}

/** Construct the SQLite repository backing `@sigo/skills` inside shared `bots.sqlite`. */
export function createSkillStore(sqlite: SqliteStore): SkillStore {
  function execOf(exec?: SqliteExecutor): SqliteExecutor {
    return exec ?? sqlite;
  }

  function listSkills(exec?: SqliteExecutor): StoredSkillRow[] {
    return execOf(exec)
      .all("SELECT * FROM skill_skills ORDER BY updated_at DESC, slug ASC")
      .map(rowToStoredSkill);
  }

  function getSkillById(skillId: string, exec?: SqliteExecutor): StoredSkillRow | undefined {
    const row = execOf(exec).get("SELECT * FROM skill_skills WHERE id = ?", skillId);
    return row ? rowToStoredSkill(row) : undefined;
  }

  function getSkillBySlug(slug: string, exec?: SqliteExecutor): StoredSkillRow | undefined {
    const row = execOf(exec).get("SELECT * FROM skill_skills WHERE slug = ?", slug);
    return row ? rowToStoredSkill(row) : undefined;
  }

  function getVersionById(
    versionId: string,
    exec?: SqliteExecutor,
  ): SkillVersionRecord | undefined {
    const row = execOf(exec).get("SELECT * FROM skill_versions WHERE id = ?", versionId);
    return row ? rowToVersion(row) : undefined;
  }

  function listVersions(skillId: string, exec?: SqliteExecutor): SkillVersionRecord[] {
    return execOf(exec)
      .all("SELECT * FROM skill_versions WHERE skill_id = ? ORDER BY version_number DESC", skillId)
      .map(rowToVersion);
  }

  function commitSkillVersion(
    input: CommitSkillVersionInput,
    exec?: SqliteExecutor,
  ): CommitSkillVersionResult {
    const db = execOf(exec);
    const existing = getSkillBySlug(input.slug, db);
    const normalizedRefs = withReferenceHashes(input.references);
    const contentSha256 = computeContentSha256(input.skillMarkdown, normalizedRefs);

    // Sticky taint provenance invariant:
    // Imported or tainted-turn skills remain marked untrusted across subsequent edits!
    // Similarly, if this version derives from a tainted ancestor skill/version, taint carries forward.
    let derivedTaint = false;
    let derivedTaintSource: string | undefined;
    if (input.derivedFromVersionId) {
      const parentRef = getVersionById(input.derivedFromVersionId, db);
      if (parentRef?.tainted) {
        derivedTaint = true;
        derivedTaintSource = parentRef.taintSource ?? `derived:${parentRef.skillId}`;
      }
    } else if (input.derivedFromSkillId) {
      const parentSkill = getSkillById(input.derivedFromSkillId, db);
      if (parentSkill?.tainted) {
        derivedTaint = true;
        derivedTaintSource = parentSkill.taintSource ?? `derived:${parentSkill.slug}`;
      }
    }

    const inheritedTaint = existing?.tainted === true;
    const isTainted =
      input.tainted ||
      inheritedTaint ||
      derivedTaint ||
      input.sourceKind === "imported" ||
      input.sourceKind === "tainted_turn";

    const resolvedTaintSource = isTainted
      ? (input.taintSource ??
        existing?.taintSource ??
        derivedTaintSource ??
        (input.sourceKind === "imported" ? "imported" : "tainted_turn"))
      : undefined;

    const resolvedSourceKind: SkillSourceKind =
      existing && (existing.sourceKind === "imported" || existing.sourceKind === "tainted_turn")
        ? existing.sourceKind
        : isTainted && input.sourceKind === "user"
          ? "tainted_turn"
          : input.sourceKind;

    const skillId = existing?.id ?? `skill_${randomBytes(6).toString("hex")}`;
    const versionId = `skv_${randomUUID().slice(0, 12)}`;
    const maxVersionRow = db.get(
      "SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM skill_versions WHERE skill_id = ?",
      skillId,
    );
    const nextVersionNumber = Number(maxVersionRow?.["max_ver"] ?? 0) + 1;
    const enabled = input.enabled ?? existing?.enabled ?? true;
    const forkedFrom = input.forkedFromOfficialSlug ?? existing?.forkedFromOfficialSlug;

    if (!existing) {
      db.run(
        `INSERT INTO skill_skills (
          id, slug, name, description, user_authored_description, source_kind, tainted,
          taint_source, forked_from_official_slug, enabled, active_version_id, active_version_number,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        skillId,
        input.slug,
        input.name,
        input.description,
        input.userAuthoredDescription ? 1 : 0,
        resolvedSourceKind,
        isTainted ? 1 : 0,
        resolvedTaintSource ?? null,
        forkedFrom ?? null,
        enabled ? 1 : 0,
        versionId,
        nextVersionNumber,
        input.now,
        input.now,
      );
    }

    db.run(
      `INSERT INTO skill_versions (
        id, skill_id, version_number, content_sha256, name, description, user_authored_description,
        skill_markdown, references_json, source_kind, tainted, taint_source, origin_turn_id,
        parent_version_id, derived_from_skill_id, derived_from_version_id, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      versionId,
      skillId,
      nextVersionNumber,
      contentSha256,
      input.name,
      input.description,
      input.userAuthoredDescription ? 1 : 0,
      input.skillMarkdown,
      JSON.stringify(normalizedRefs),
      resolvedSourceKind,
      isTainted ? 1 : 0,
      resolvedTaintSource ?? null,
      input.originTurnId ?? null,
      existing?.activeVersionId ?? null,
      input.derivedFromSkillId ?? null,
      input.derivedFromVersionId ?? null,
      input.createdBy,
      input.now,
    );

    if (existing) {
      db.run(
        `UPDATE skill_skills
         SET name = ?, description = ?, user_authored_description = ?, source_kind = ?,
             tainted = ?, taint_source = ?, forked_from_official_slug = ?, enabled = ?,
             active_version_id = ?, active_version_number = ?, updated_at = ?
         WHERE id = ?`,
        input.name,
        input.description,
        input.userAuthoredDescription ? 1 : 0,
        resolvedSourceKind,
        isTainted ? 1 : 0,
        resolvedTaintSource ?? null,
        forkedFrom ?? null,
        enabled ? 1 : 0,
        versionId,
        nextVersionNumber,
        input.now,
        skillId,
      );
    }

    const skill = getSkillById(skillId, db);
    const version = getVersionById(versionId, db);
    if (!skill || !version) {
      throw new Error(`Failed to persist skill "${input.slug}".`);
    }
    return { skill, version, created: !existing };
  }

  function setSkillEnabled(
    skillId: string,
    enabled: boolean,
    now: number,
    exec?: SqliteExecutor,
  ): StoredSkillRow | undefined {
    const db = execOf(exec);
    const existing = getSkillById(skillId, db);
    if (!existing) return undefined;
    db.run(
      "UPDATE skill_skills SET enabled = ?, updated_at = ? WHERE id = ?",
      enabled ? 1 : 0,
      now,
      skillId,
    );
    return getSkillById(skillId, db);
  }

  function deleteSkill(skillId: string, exec?: SqliteExecutor): boolean {
    const db = execOf(exec);
    const existing = getSkillById(skillId, db);
    if (!existing) return false;
    db.run("DELETE FROM skill_bot_bindings WHERE skill_ref = ?", `skill:${skillId}`);
    const changes = db.run("DELETE FROM skill_skills WHERE id = ?", skillId);
    return changes.changes > 0;
  }

  function setBotBinding(
    botId: string,
    skillRef: string,
    enabled: boolean,
    now: number,
    exec?: SqliteExecutor,
  ): void {
    execOf(exec).run(
      `INSERT INTO skill_bot_bindings (bot_id, skill_ref, enabled, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (bot_id, skill_ref) DO UPDATE SET
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
      botId,
      skillRef,
      enabled ? 1 : 0,
      now,
    );
  }

  function listBotBindings(botId: string, exec?: SqliteExecutor): BotSkillBindingRow[] {
    return execOf(exec)
      .all(
        "SELECT bot_id, skill_ref, enabled, updated_at FROM skill_bot_bindings WHERE bot_id = ?",
        botId,
      )
      .map((row) => ({
        botId: String(row["bot_id"]),
        skillRef: String(row["skill_ref"]),
        enabled: Number(row["enabled"]) !== 0,
        updatedAt: Number(row["updated_at"]),
      }));
  }

  function deleteBotBindings(botId: string, exec?: SqliteExecutor): void {
    execOf(exec).run("DELETE FROM skill_bot_bindings WHERE bot_id = ?", botId);
  }

  /**
   * Compute the full transitive descendant set for a root skill/version in `skill_versions`,
   * identifying which versions must be revoked and which prior clean version (if any) each
   * affected skill reverts to.
   */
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

  return {
    sqlite,
    listSkills,
    getSkillById,
    getSkillBySlug,
    getVersionById,
    listVersions,
    commitSkillVersion,
    setSkillEnabled,
    deleteSkill,
    setBotBinding,
    listBotBindings,
    deleteBotBindings,
    previewCascadeRevocation,
    executeCascadeRevocation,
  };
}
