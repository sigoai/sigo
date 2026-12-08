import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  formatSkillMarkdown,
  getOfficialSkill,
  isOfficialSkillSlug,
  normalizeSkillSlug,
  OFFICIAL_SKILLS,
  officialSkillForPreset,
  parseSkillMarkdown,
  type CascadeRevocationPreview,
  type CascadeRevocationResult,
  type ExportSkillResponse,
  type ForkOfficialSkillRequest,
  type ForkOfficialSkillResponse,
  type ImportSkillRequest,
  type ImportSkillResponse,
  type OfficialSkillDefinition,
  type SaveSkillRequest,
  type SaveSkillResponse,
  type SkillBundle,
  type SkillCatalogSnapshot,
  type SkillDetail,
  type SkillReferenceFile,
  type SkillSummary,
  type SkillVersionRecord,
  type ToggleSkillRequest,
} from "../contract.ts";
import {
  buildSkillCatalog,
  isSkillCatalogEligible,
  type BuildSkillCatalogOptions,
} from "../domain/catalog.ts";
import type {
  RunSkillMountResult,
  SkillFileStore,
  WorkspaceSkillRecord,
} from "../infrastructure/skill-file-store.ts";
import type {
  BotSkillBindingRow,
  SkillStore,
  StoredSkillRow,
} from "../infrastructure/skill-store.ts";

export type SkillServiceErrorCode =
  | "skill_not_found"
  | "official_skill_read_only"
  | "workspace_skill_read_only"
  | "slug_conflict"
  | "invalid_skill"
  | "invalid_request";

/** Typed domain error surfaced by `SkillService` for stable HTTP error mapping. */
export class SkillServiceError extends Error {
  readonly code: SkillServiceErrorCode;

  constructor(code: SkillServiceErrorCode, message: string) {
    super(message);
    this.name = "SkillServiceError";
    this.code = code;
  }
}

export interface SaveSkillFromTurnInput {
  readonly botId: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly references?: readonly SkillReferenceFile[] | undefined;
  readonly tainted: boolean;
  readonly taintSource?: string | undefined;
  readonly originTurnId?: string | undefined;
  readonly derivedFromSkillId?: string | undefined;
  readonly derivedFromVersionId?: string | undefined;
  readonly userAuthoredDescription?: boolean | undefined;
}

/** Portable skills payload for `SIGO-379` `BotMigrationBundle` export/import. */
export interface SkillsMigrationBundle {
  readonly formatVersion: 1;
  readonly bundles: readonly SkillBundle[];
  readonly bindings: readonly {
    readonly skillRef: string;
    readonly enabled: boolean;
  }[];
}

export interface SkillServiceOptions {
  readonly store: SkillStore;
  readonly files: SkillFileStore;
  readonly officialSkills?: readonly OfficialSkillDefinition[];
  readonly now?: () => number;
}

export interface SkillService {
  readonly store: SkillStore;
  readonly files: SkillFileStore;
  /** Synchronize all currently enabled persisted skills to `<env>/skills/<slug>/SKILL.md`. */
  syncAllActiveSkillsToDisk(): void;
  /** Bind the Official skill matching a Bot creation preset by reference without touching SOUL.md. */
  bindPresetOfficialSkill(botId: string, preset: string): OfficialSkillDefinition | undefined;
  /** Remove Bot-scoped bindings when a Bot is deleted. */
  deleteBotBindings(botId: string): void;
  listSkills(options?: {
    readonly botId?: string | undefined;
    readonly workspaceRoot?: string | undefined;
  }): SkillSummary[];
  getSkill(
    slugOrId: string,
    options?: {
      readonly botId?: string | undefined;
      readonly workspaceRoot?: string | undefined;
    },
  ): SkillDetail | undefined;
  getSkillCatalog(options?: {
    readonly botId?: string | undefined;
    readonly workspaceRoot?: string | undefined;
    readonly maxTokens?: number | undefined;
    readonly maxEntries?: number | undefined;
  }): SkillCatalogSnapshot;
  saveSkill(input: SaveSkillRequest): SaveSkillResponse;
  saveSkillFromTurn(input: SaveSkillFromTurnInput): SaveSkillResponse;
  forkOfficialSkill(input: ForkOfficialSkillRequest): ForkOfficialSkillResponse;
  toggleSkill(input: ToggleSkillRequest): SkillSummary;
  deleteSkill(skillId: string): boolean;
  importSkill(input: ImportSkillRequest): ImportSkillResponse;
  exportSkill(slugOrId: string, targetDirectory?: string): ExportSkillResponse;
  listVersions(skillId: string): SkillVersionRecord[];
  discoverWorkspaceSkills(workspaceRoot: string): SkillSummary[];
  previewCascadeRevocation(
    skillId: string,
    versionId?: string,
  ): CascadeRevocationPreview | undefined;
  executeCascadeRevocation(input: {
    readonly skillId: string;
    readonly versionId?: string | undefined;
    readonly reason?: string | undefined;
  }): CascadeRevocationResult | undefined;
  /** Materialize enabled skills for a Bot into an isolated `herdr-core` Run mount directory. */
  mountSkillsForRun(input: {
    readonly botId: string;
    readonly runId: string;
    readonly workspaceRoot?: string | undefined;
  }): RunSkillMountResult;
  cleanupRunMount(runId: string): void;
  /** Export a Bot's skills and bindings for `SIGO-379` `BotMigrationBundle`. */
  exportMigrationBundle(botId?: string): SkillsMigrationBundle;
  /** Import a `SIGO-379` `BotMigrationBundle` skills payload atomically. */
  importMigrationBundle(
    bundle: SkillsMigrationBundle,
    targetBotId?: string,
    tx?: SqliteExecutor,
  ): { readonly importedCount: number; readonly boundCount: number };
}

function bindingMapFor(bindings: readonly BotSkillBindingRow[]): Map<string, boolean> {
  return new Map(bindings.map((row) => [row.skillRef, row.enabled]));
}

function toOfficialSummary(
  def: OfficialSkillDefinition,
  botBindings?: ReadonlyMap<string, boolean>,
): SkillSummary {
  const enabledForBot = botBindings ? botBindings.get(def.id) === true : true;
  const base = {
    id: def.id,
    slug: def.slug,
    name: def.name,
    description: def.description,
    userAuthoredDescription: true,
    sourceKind: "official" as const,
    trustStatus: "trusted" as const,
    tainted: false,
    officialVersion: def.version,
    enabled: true,
    enabledForBot,
    activeVersionNumber: 1,
    versionCount: 1,
    referenceCount: def.references.length,
    readOnly: true,
    createdAt: 0,
    updatedAt: 0,
  };
  return {
    ...base,
    inCatalog: isSkillCatalogEligible(base),
  };
}

function toOfficialDetail(
  def: OfficialSkillDefinition,
  botBindings?: ReadonlyMap<string, boolean>,
): SkillDetail {
  return {
    ...toOfficialSummary(def, botBindings),
    skillMarkdown: def.skillMarkdown,
    references: def.references,
    versions: [],
  };
}

function toWorkspaceSummary(record: WorkspaceSkillRecord): SkillSummary {
  const base = {
    id: record.id,
    slug: record.slug,
    name: record.name,
    description: record.description,
    userAuthoredDescription: true,
    sourceKind: "workspace" as const,
    trustStatus: "trusted" as const,
    tainted: false,
    enabled: true,
    enabledForBot: true,
    activeVersionNumber: 1,
    versionCount: 1,
    referenceCount: record.references.length,
    readOnly: true,
    workspacePath: record.workspacePath,
    createdAt: record.updatedAt,
    updatedAt: record.updatedAt,
  };
  return {
    ...base,
    inCatalog: isSkillCatalogEligible(base),
  };
}

function toWorkspaceDetail(record: WorkspaceSkillRecord): SkillDetail {
  return {
    ...toWorkspaceSummary(record),
    skillMarkdown: record.skillMarkdown,
    references: record.references,
    versions: [],
  };
}

function toStoredSummary(
  row: StoredSkillRow,
  versions: readonly SkillVersionRecord[],
  botBindings?: ReadonlyMap<string, boolean>,
): SkillSummary {
  const activeVersion = row.activeVersionId
    ? versions.find((v) => v.id === row.activeVersionId)
    : versions[0];
  // Persisted environment skills default to enabledForBot=true unless explicitly unbound for that Bot.
  const refKey = `skill:${row.id}`;
  const explicitBinding = botBindings?.get(refKey);
  const enabledForBot = explicitBinding === undefined ? row.enabled : explicitBinding;
  const base = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    userAuthoredDescription: row.userAuthoredDescription,
    sourceKind: row.sourceKind,
    trustStatus: row.tainted ? ("untrusted" as const) : ("trusted" as const),
    tainted: row.tainted,
    ...(row.taintSource !== undefined && { taintSource: row.taintSource }),
    ...(row.forkedFromOfficialSlug !== undefined && {
      forkedFromOfficialSlug: row.forkedFromOfficialSlug,
    }),
    enabled: row.enabled,
    enabledForBot,
    ...(row.activeVersionId !== undefined && { activeVersionId: row.activeVersionId }),
    activeVersionNumber: row.activeVersionNumber,
    versionCount: versions.length,
    referenceCount: activeVersion?.references.length ?? 0,
    readOnly: false,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  return {
    ...base,
    inCatalog: isSkillCatalogEligible(base),
  };
}

/** Authoritative `@sigo/skills` application service (ADR-0031, SIGO-375). */
export function createSkillService(options: SkillServiceOptions): SkillService {
  const clock = options.now ?? (() => Date.now());
  const officialDefs = options.officialSkills ?? OFFICIAL_SKILLS;
  const officialBySlug = new Map<string, OfficialSkillDefinition>(
    officialDefs.map((def) => [def.slug, def]),
  );

  function findOfficial(slugOrId: string): OfficialSkillDefinition | undefined {
    const clean = slugOrId.startsWith("official:") ? slugOrId.slice("official:".length) : slugOrId;
    return officialBySlug.get(clean);
  }

  function toStoredDetail(
    row: StoredSkillRow,
    botBindings?: ReadonlyMap<string, boolean>,
  ): SkillDetail {
    const versions = options.store.listVersions(row.id);
    const activeVersion = row.activeVersionId
      ? versions.find((v) => v.id === row.activeVersionId)
      : versions[0];
    return {
      ...toStoredSummary(row, versions, botBindings),
      skillMarkdown: activeVersion?.skillMarkdown ?? "",
      references: activeVersion?.references ?? [],
      versions,
    };
  }

  function syncStoredSkillToDisk(row: StoredSkillRow): void {
    if (!row.enabled || !row.activeVersionId) {
      options.files.removeSyncedSkill(row.slug);
      return;
    }
    const version = options.store.getVersionById(row.activeVersionId);
    if (!version || version.revokedAt !== undefined) {
      options.files.removeSyncedSkill(row.slug);
      return;
    }
    options.files.syncActiveSkill({
      slug: row.slug,
      skillMarkdown: version.skillMarkdown,
      references: version.references,
    });
  }

  function syncAllActiveSkillsToDisk(): void {
    for (const row of options.store.listSkills()) {
      syncStoredSkillToDisk(row);
    }
  }

  function bindPresetOfficialSkill(
    botId: string,
    preset: string,
  ): OfficialSkillDefinition | undefined {
    const def = officialSkillForPreset(preset);
    if (!def) return undefined;
    options.store.setBotBinding(botId, def.id, true, clock());
    return def;
  }

  function deleteBotBindings(botId: string): void {
    options.store.deleteBotBindings(botId);
  }

  function listSkills(opts?: {
    readonly botId?: string | undefined;
    readonly workspaceRoot?: string | undefined;
  }): SkillSummary[] {
    const botBindings = opts?.botId
      ? bindingMapFor(options.store.listBotBindings(opts.botId))
      : undefined;

    const results: SkillSummary[] = [];
    const seenSlugs = new Set<string>();

    // 1. Persisted skills (user, imported, tainted_turn)
    for (const row of options.store.listSkills()) {
      const versions = options.store.listVersions(row.id);
      results.push(toStoredSummary(row, versions, botBindings));
      seenSlugs.add(row.slug);
    }

    // 2. Built-in Official skills
    for (const def of officialDefs) {
      results.push(toOfficialSummary(def, botBindings));
      seenSlugs.add(def.slug);
    }

    // 3. Optional read-only workspace `.agents/skills` discovery
    if (opts?.workspaceRoot) {
      for (const ws of options.files.discoverWorkspaceSkills(opts.workspaceRoot)) {
        if (seenSlugs.has(ws.slug)) continue;
        results.push(toWorkspaceSummary(ws));
        seenSlugs.add(ws.slug);
      }
    }

    return results;
  }

  function getSkill(
    slugOrId: string,
    opts?: {
      readonly botId?: string | undefined;
      readonly workspaceRoot?: string | undefined;
    },
  ): SkillDetail | undefined {
    const botBindings = opts?.botId
      ? bindingMapFor(options.store.listBotBindings(opts.botId))
      : undefined;

    const cleanId = slugOrId.startsWith("skill:") ? slugOrId.slice("skill:".length) : slugOrId;
    const byId = options.store.getSkillById(cleanId);
    if (byId) return toStoredDetail(byId, botBindings);

    const bySlug = options.store.getSkillBySlug(cleanId);
    if (bySlug) return toStoredDetail(bySlug, botBindings);

    const official = findOfficial(slugOrId);
    if (official) return toOfficialDetail(official, botBindings);

    if (opts?.workspaceRoot) {
      const wsSlug = slugOrId.startsWith("workspace:")
        ? slugOrId.slice("workspace:".length)
        : slugOrId;
      const ws = options.files
        .discoverWorkspaceSkills(opts.workspaceRoot)
        .find((item) => item.slug === wsSlug || item.id === slugOrId);
      if (ws) return toWorkspaceDetail(ws);
    }

    return undefined;
  }

  function getSkillCatalog(opts?: {
    readonly botId?: string | undefined;
    readonly workspaceRoot?: string | undefined;
    readonly maxTokens?: number | undefined;
    readonly maxEntries?: number | undefined;
  }): SkillCatalogSnapshot {
    const skills = listSkills({
      ...(opts?.botId !== undefined && { botId: opts.botId }),
      ...(opts?.workspaceRoot !== undefined && { workspaceRoot: opts.workspaceRoot }),
    });
    const buildOpts: BuildSkillCatalogOptions = {
      ...(opts?.maxTokens !== undefined && { maxTokens: opts.maxTokens }),
      ...(opts?.maxEntries !== undefined && { maxEntries: opts.maxEntries }),
    };
    return buildSkillCatalog(skills, buildOpts);
  }

  function saveSkill(input: SaveSkillRequest): SaveSkillResponse {
    if (isOfficialSkillSlug(input.slug)) {
      throw new SkillServiceError(
        "official_skill_read_only",
        `Official skill "${input.slug}" is read-only. Fork it into an editable skill first.`,
      );
    }
    const timestamp = clock();
    const existing = options.store.getSkillBySlug(input.slug);
    const skillMarkdown = formatSkillMarkdown({
      name: input.name,
      description: input.description,
      body: input.body,
    });
    const references = input.references ?? [];

    const committed = options.store.sqlite.transaction((tx) => {
      const res = options.store.commitSkillVersion(
        {
          slug: input.slug,
          name: input.name,
          description: input.description,
          userAuthoredDescription: input.userAuthoredDescription ?? true,
          skillMarkdown,
          references,
          sourceKind: existing?.sourceKind ?? "user",
          tainted: existing?.tainted ?? false,
          ...(existing?.taintSource !== undefined && { taintSource: existing.taintSource }),
          createdBy: "user",
          now: timestamp,
        },
        tx,
      );
      if (input.botId) {
        options.store.setBotBinding(input.botId, `skill:${res.skill.id}`, true, timestamp, tx);
      }
      return res;
    });

    syncStoredSkillToDisk(committed.skill);
    const botBindings = input.botId
      ? bindingMapFor(options.store.listBotBindings(input.botId))
      : undefined;
    return {
      skill: toStoredDetail(committed.skill, botBindings),
      version: committed.version,
    };
  }

  function saveSkillFromTurn(input: SaveSkillFromTurnInput): SaveSkillResponse {
    if (isOfficialSkillSlug(input.slug)) {
      throw new SkillServiceError(
        "official_skill_read_only",
        `Official skill "${input.slug}" cannot be overwritten directly; fork it under a new slug.`,
      );
    }
    const timestamp = clock();
    const existing = options.store.getSkillBySlug(input.slug);
    const skillMarkdown = formatSkillMarkdown({
      name: input.name,
      description: input.description,
      body: input.body,
    });
    const references = input.references ?? [];
    const isTainted = input.tainted || existing?.tainted === true;

    const committed = options.store.sqlite.transaction((tx) => {
      const res = options.store.commitSkillVersion(
        {
          slug: input.slug,
          name: input.name,
          description: input.description,
          // Tainted-turn skills MUST NOT enter SkillCatalog until the user authors a description.
          userAuthoredDescription: isTainted ? (input.userAuthoredDescription ?? false) : true,
          skillMarkdown,
          references,
          sourceKind: isTainted ? "tainted_turn" : (existing?.sourceKind ?? "user"),
          tainted: isTainted,
          ...(isTainted && {
            taintSource: input.taintSource ?? existing?.taintSource ?? "tainted_turn",
          }),
          ...(input.originTurnId !== undefined && { originTurnId: input.originTurnId }),
          ...(input.derivedFromSkillId !== undefined && {
            derivedFromSkillId: input.derivedFromSkillId,
          }),
          ...(input.derivedFromVersionId !== undefined && {
            derivedFromVersionId: input.derivedFromVersionId,
          }),
          createdBy: "bot",
          now: timestamp,
        },
        tx,
      );
      options.store.setBotBinding(input.botId, `skill:${res.skill.id}`, true, timestamp, tx);
      return res;
    });

    syncStoredSkillToDisk(committed.skill);
    const botBindings = bindingMapFor(options.store.listBotBindings(input.botId));
    return {
      skill: toStoredDetail(committed.skill, botBindings),
      version: committed.version,
    };
  }

  function forkOfficialSkill(input: ForkOfficialSkillRequest): ForkOfficialSkillResponse {
    const official = findOfficial(input.officialSlug) ?? getOfficialSkill(input.officialSlug);
    if (!official) {
      throw new SkillServiceError(
        "skill_not_found",
        `Official skill "${input.officialSlug}" not found.`,
      );
    }

    let targetSlug = input.newSlug ?? `${official.slug}-custom`;
    if (isOfficialSkillSlug(targetSlug)) {
      throw new SkillServiceError(
        "slug_conflict",
        `Cannot fork into reserved Official skill slug "${targetSlug}".`,
      );
    }
    // Auto-disambiguate default fork slug if user clicks Fork multiple times without specifying newSlug.
    if (!input.newSlug && options.store.getSkillBySlug(targetSlug)) {
      let suffix = 2;
      while (options.store.getSkillBySlug(`${official.slug}-custom-${suffix}`)) {
        suffix += 1;
      }
      targetSlug = `${official.slug}-custom-${suffix}`;
    } else if (options.store.getSkillBySlug(targetSlug)) {
      throw new SkillServiceError("slug_conflict", `Skill "${targetSlug}" already exists.`);
    }

    const timestamp = clock();
    const forkName = input.name?.trim() || `${official.name} (Custom)`;
    const parsedOfficial = parseSkillMarkdown(official.skillMarkdown);
    const skillMarkdown = formatSkillMarkdown({
      name: forkName,
      description: official.description,
      body: parsedOfficial.body,
      version: official.version,
    });

    const committed = options.store.sqlite.transaction((tx) => {
      const res = options.store.commitSkillVersion(
        {
          slug: targetSlug,
          name: forkName,
          description: official.description,
          userAuthoredDescription: true,
          skillMarkdown,
          references: official.references,
          sourceKind: "user",
          tainted: false,
          forkedFromOfficialSlug: official.slug,
          createdBy: "user",
          now: timestamp,
        },
        tx,
      );
      if (input.botId) {
        options.store.setBotBinding(input.botId, `skill:${res.skill.id}`, true, timestamp, tx);
        // Disable the Official reference for this Bot so the editable fork supersedes it cleanly.
        options.store.setBotBinding(input.botId, official.id, false, timestamp, tx);
      }
      return res;
    });

    syncStoredSkillToDisk(committed.skill);
    const botBindings = input.botId
      ? bindingMapFor(options.store.listBotBindings(input.botId))
      : undefined;
    return {
      skill: toStoredDetail(committed.skill, botBindings),
      version: committed.version,
    };
  }

  function toggleSkill(input: ToggleSkillRequest): SkillSummary {
    const timestamp = clock();
    const official = findOfficial(input.skillRef);
    if (official) {
      if (!input.botId) {
        throw new SkillServiceError(
          "invalid_request",
          "Enabling or disabling an Official skill requires a botId.",
        );
      }
      options.store.setBotBinding(input.botId, official.id, input.enabled, timestamp);
      const botBindings = bindingMapFor(options.store.listBotBindings(input.botId));
      return toOfficialSummary(official, botBindings);
    }

    const cleanId = input.skillRef.startsWith("skill:")
      ? input.skillRef.slice("skill:".length)
      : input.skillRef;
    const row = options.store.getSkillById(cleanId) ?? options.store.getSkillBySlug(cleanId);
    if (!row) {
      throw new SkillServiceError("skill_not_found", `Skill "${input.skillRef}" not found.`);
    }

    if (input.botId) {
      options.store.setBotBinding(input.botId, `skill:${row.id}`, input.enabled, timestamp);
      // If turning on for a Bot while globally disabled, also re-enable the skill and sync disk.
      const latest =
        input.enabled && !row.enabled
          ? (options.store.setSkillEnabled(row.id, true, timestamp) ?? row)
          : row;
      syncStoredSkillToDisk(latest);
      const botBindings = bindingMapFor(options.store.listBotBindings(input.botId));
      return toStoredSummary(latest, options.store.listVersions(latest.id), botBindings);
    }

    const updated = options.store.setSkillEnabled(row.id, input.enabled, timestamp);
    if (!updated) {
      throw new SkillServiceError("skill_not_found", `Skill "${input.skillRef}" not found.`);
    }
    syncStoredSkillToDisk(updated);
    return toStoredSummary(updated, options.store.listVersions(updated.id));
  }

  function deleteSkill(skillId: string): boolean {
    const existing = options.store.getSkillById(skillId) ?? options.store.getSkillBySlug(skillId);
    if (!existing) return false;
    const deleted = options.store.deleteSkill(existing.id);
    if (deleted) {
      options.files.removeSyncedSkill(existing.slug);
    }
    return deleted;
  }

  function importSkill(input: ImportSkillRequest): ImportSkillResponse {
    let bundle: SkillBundle;
    if (input.directoryPath) {
      try {
        bundle = options.files.importDirectory(input.directoryPath);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to read skill directory.";
        throw new SkillServiceError("invalid_skill", message);
      }
    } else if (input.skillMarkdown) {
      const parsed = parseSkillMarkdown(input.skillMarkdown);
      const candidateSlug =
        input.slug ?? normalizeSkillSlug(input.name ?? parsed.name ?? "imported-skill");
      if (!candidateSlug) {
        throw new SkillServiceError("invalid_skill", "Could not derive a valid skill slug.");
      }
      const name = input.name?.trim() || parsed.name?.trim() || candidateSlug;
      const description =
        input.description?.trim() || parsed.description?.trim() || `Imported skill ${name}`;
      const skillMarkdown = input.skillMarkdown.trimStart().startsWith("---\n")
        ? input.skillMarkdown
        : formatSkillMarkdown({ name, description, body: input.skillMarkdown });
      bundle = {
        formatVersion: 1,
        slug: candidateSlug,
        name,
        description,
        skillMarkdown,
        references: input.references ?? [],
        sourceKind: "imported",
        tainted: true,
      };
    } else {
      throw new SkillServiceError(
        "invalid_request",
        "Import requires either directoryPath or skillMarkdown.",
      );
    }

    const slug = input.slug ?? bundle.slug;
    if (isOfficialSkillSlug(slug)) {
      throw new SkillServiceError(
        "official_skill_read_only",
        `Cannot import into reserved Official skill slug "${slug}".`,
      );
    }

    const timestamp = clock();
    const name = input.name?.trim() || bundle.name;
    const description = input.description?.trim() || bundle.description;
    const taintSource = input.sourceLabel?.trim()
      ? `import:${input.sourceLabel.trim()}`
      : input.directoryPath
        ? `import:directory`
        : "import:manual";

    const committed = options.store.sqlite.transaction((tx) => {
      const res = options.store.commitSkillVersion(
        {
          slug,
          name,
          description,
          // Imported skills stay excluded from SkillCatalog until user explicitly authors description.
          userAuthoredDescription: input.userAuthoredDescription ?? false,
          skillMarkdown: bundle.skillMarkdown,
          references: input.references ?? bundle.references,
          sourceKind: "imported",
          tainted: true,
          taintSource,
          createdBy: "import",
          now: timestamp,
        },
        tx,
      );
      if (input.botId) {
        options.store.setBotBinding(input.botId, `skill:${res.skill.id}`, true, timestamp, tx);
      }
      return res;
    });

    syncStoredSkillToDisk(committed.skill);
    const botBindings = input.botId
      ? bindingMapFor(options.store.listBotBindings(input.botId))
      : undefined;
    return {
      skill: toStoredDetail(committed.skill, botBindings),
      version: committed.version,
    };
  }

  function exportSkill(slugOrId: string, targetDirectory?: string): ExportSkillResponse {
    const detail = getSkill(slugOrId);
    if (!detail) {
      throw new SkillServiceError("skill_not_found", `Skill "${slugOrId}" not found.`);
    }
    const bundle: SkillBundle = {
      formatVersion: 1,
      slug: detail.slug,
      name: detail.name,
      description: detail.description,
      skillMarkdown: detail.skillMarkdown,
      references: detail.references,
      sourceKind: detail.sourceKind,
      tainted: detail.tainted,
      ...(detail.taintSource !== undefined && { taintSource: detail.taintSource }),
      userAuthoredDescription: detail.userAuthoredDescription,
      ...(detail.forkedFromOfficialSlug !== undefined && {
        forkedFromOfficialSlug: detail.forkedFromOfficialSlug,
      }),
    };
    const exportedPath = targetDirectory
      ? options.files.exportDirectory(bundle, targetDirectory)
      : undefined;
    return {
      bundle,
      ...(exportedPath !== undefined && { exportedPath }),
    };
  }

  function listVersions(skillId: string): SkillVersionRecord[] {
    return options.store.listVersions(skillId);
  }

  function discoverWorkspaceSkills(workspaceRoot: string): SkillSummary[] {
    return options.files.discoverWorkspaceSkills(workspaceRoot).map(toWorkspaceSummary);
  }

  function previewCascadeRevocation(
    skillId: string,
    versionId?: string,
  ): CascadeRevocationPreview | undefined {
    const row = options.store.getSkillById(skillId) ?? options.store.getSkillBySlug(skillId);
    if (!row) return undefined;
    return options.store.previewCascadeRevocation(row.id, versionId);
  }

  function executeCascadeRevocation(input: {
    readonly skillId: string;
    readonly versionId?: string | undefined;
    readonly reason?: string | undefined;
  }): CascadeRevocationResult | undefined {
    const row =
      options.store.getSkillById(input.skillId) ?? options.store.getSkillBySlug(input.skillId);
    if (!row) return undefined;
    const result = options.store.executeCascadeRevocation({
      rootSkillId: row.id,
      ...(input.versionId !== undefined && { rootVersionId: input.versionId }),
      reason: input.reason?.trim() || "User-initiated cascade revocation",
      now: clock(),
    });
    if (!result) return undefined;
    // Re-sync every affected skill on disk after single-transaction SQLite commit.
    for (const affected of result.affectedSkills) {
      const updated = options.store.getSkillById(affected.skillId);
      if (updated) {
        syncStoredSkillToDisk(updated);
      } else {
        options.files.removeSyncedSkill(affected.slug);
      }
    }
    return result;
  }

  function mountSkillsForRun(input: {
    readonly botId: string;
    readonly runId: string;
    readonly workspaceRoot?: string | undefined;
  }): RunSkillMountResult {
    const skills = listSkills({
      botId: input.botId,
      ...(input.workspaceRoot !== undefined && { workspaceRoot: input.workspaceRoot }),
    });
    const toMount: Array<{
      readonly slug: string;
      readonly name: string;
      readonly description: string;
      readonly sourceKind: string;
      readonly tainted: boolean;
      readonly skillMarkdown: string;
      readonly references: readonly SkillReferenceFile[];
    }> = [];

    for (const summary of skills) {
      // Mount only skills enabled for this Bot and catalog-eligible (tainted skills without
      // user-authored catalog description are never silently mounted into Runs).
      if (!summary.inCatalog) continue;
      const detail = getSkill(summary.id, {
        botId: input.botId,
        ...(input.workspaceRoot !== undefined && { workspaceRoot: input.workspaceRoot }),
      });
      if (!detail) continue;
      toMount.push({
        slug: detail.slug,
        name: detail.name,
        description: detail.description,
        sourceKind: detail.sourceKind,
        tainted: detail.tainted,
        skillMarkdown: detail.skillMarkdown,
        references: detail.references,
      });
    }

    return options.files.mountSkillsForRun({
      runId: input.runId,
      skills: toMount,
    });
  }

  function cleanupRunMount(runId: string): void {
    options.files.cleanupRunMount(runId);
  }

  function exportMigrationBundle(botId?: string): SkillsMigrationBundle {
    const persisted = options.store.listSkills();
    const bundles: SkillBundle[] = [];
    for (const row of persisted) {
      const detail = toStoredDetail(row);
      bundles.push({
        formatVersion: 1,
        slug: detail.slug,
        name: detail.name,
        description: detail.description,
        skillMarkdown: detail.skillMarkdown,
        references: detail.references,
        sourceKind: detail.sourceKind,
        tainted: detail.tainted,
        ...(detail.taintSource !== undefined && { taintSource: detail.taintSource }),
        userAuthoredDescription: detail.userAuthoredDescription,
        ...(detail.forkedFromOfficialSlug !== undefined && {
          forkedFromOfficialSlug: detail.forkedFromOfficialSlug,
        }),
      });
    }
    const rawBindings = botId ? options.store.listBotBindings(botId) : [];
    const bindings = rawBindings.map((row) => {
      if (row.skillRef.startsWith("skill:")) {
        const skillId = row.skillRef.slice("skill:".length);
        const skill = options.store.getSkillById(skillId);
        if (skill) {
          return { skillRef: `slug:${skill.slug}`, enabled: row.enabled };
        }
      }
      return { skillRef: row.skillRef, enabled: row.enabled };
    });
    return {
      formatVersion: 1,
      bundles,
      bindings,
    };
  }

  function importMigrationBundle(
    bundle: SkillsMigrationBundle,
    targetBotId?: string,
    externalTx?: SqliteExecutor,
  ): { readonly importedCount: number; readonly boundCount: number } {
    const timestamp = clock();
    const importedSkills: StoredSkillRow[] = [];
    let boundCount = 0;

    const runImport = (tx: SqliteExecutor) => {
      const idBySlug = new Map<string, string>();
      for (const item of bundle.bundles) {
        if (isOfficialSkillSlug(item.slug)) continue;
        const committed = options.store.commitSkillVersion(
          {
            slug: item.slug,
            name: item.name,
            description: item.description,
            userAuthoredDescription: item.userAuthoredDescription ?? !item.tainted,
            skillMarkdown: item.skillMarkdown,
            references: item.references,
            sourceKind: item.sourceKind ?? (item.tainted ? "imported" : "user"),
            tainted: item.tainted ?? false,
            ...(item.taintSource !== undefined && { taintSource: item.taintSource }),
            ...(item.forkedFromOfficialSlug !== undefined && {
              forkedFromOfficialSlug: item.forkedFromOfficialSlug,
            }),
            createdBy: "import",
            now: timestamp,
          },
          tx,
        );
        importedSkills.push(committed.skill);
        idBySlug.set(committed.skill.slug, committed.skill.id);
      }

      if (targetBotId) {
        for (const binding of bundle.bindings) {
          let resolvedRef = binding.skillRef;
          if (resolvedRef.startsWith("slug:")) {
            const slug = resolvedRef.slice("slug:".length);
            const id = idBySlug.get(slug) ?? options.store.getSkillBySlug(slug, tx)?.id;
            if (!id) continue;
            resolvedRef = `skill:${id}`;
          }
          options.store.setBotBinding(targetBotId, resolvedRef, binding.enabled, timestamp, tx);
          boundCount += 1;
        }
      }
    };

    if (externalTx) {
      runImport(externalTx);
    } else {
      options.store.sqlite.transaction(runImport);
    }

    for (const skill of importedSkills) {
      syncStoredSkillToDisk(skill);
    }

    return { importedCount: importedSkills.length, boundCount };
  }

  return {
    store: options.store,
    files: options.files,
    syncAllActiveSkillsToDisk,
    bindPresetOfficialSkill,
    deleteBotBindings,
    listSkills,
    getSkill,
    getSkillCatalog,
    saveSkill,
    saveSkillFromTurn,
    forkOfficialSkill,
    toggleSkill,
    deleteSkill,
    importSkill,
    exportSkill,
    listVersions,
    discoverWorkspaceSkills,
    previewCascadeRevocation,
    executeCascadeRevocation,
    mountSkillsForRun,
    cleanupRunMount,
    exportMigrationBundle,
    importMigrationBundle,
  };
}
