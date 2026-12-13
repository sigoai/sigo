import { createHash } from "node:crypto";

import { z } from "zod";

import type {
  SkillCreator,
  SkillReferenceFile,
  SkillSourceKind,
  SkillVersionRecord,
} from "../contract.ts";
import {
  skillCreatorSchema,
  skillReferenceFileSchema,
  skillSourceKindSchema,
} from "../contract.ts";

export type SqliteRow = Record<string, unknown>;

const referencesArraySchema = z.array(skillReferenceFileSchema);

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

export function computeContentSha256(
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

export function withReferenceHashes(
  references: readonly SkillReferenceFile[],
): SkillReferenceFile[] {
  return references.map((ref) => ({
    path: ref.path,
    content: ref.content,
    sha256: ref.sha256 ?? createHash("sha256").update(ref.content).digest("hex"),
  }));
}

export function rowToStoredSkill(row: SqliteRow): StoredSkillRow {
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

export function rowToVersion(row: SqliteRow): SkillVersionRecord {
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
