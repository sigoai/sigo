import { randomBytes, randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type { SkillSourceKind, SkillVersionRecord } from "../contract.ts";
import {
  computeContentSha256,
  rowToStoredSkill,
  rowToVersion,
  withReferenceHashes,
  type BotSkillBindingRow,
  type CommitSkillVersionInput,
  type CommitSkillVersionResult,
  type StoredSkillRow,
} from "./skill-store-records.ts";

export interface SkillMainMethods {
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
}

export function createSkillMainMethods(sqlite: SqliteStore): SkillMainMethods {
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

  return {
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
  };
}
