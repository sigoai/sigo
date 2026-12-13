import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  OFFICIAL_SKILLS,
  officialSkillForPreset,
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
import { buildSkillCatalog, type BuildSkillCatalogOptions } from "../domain/catalog.ts";
import type { RunSkillMountResult, SkillFileStore } from "../infrastructure/skill-file-store.ts";
import type { SkillStore, StoredSkillRow } from "../infrastructure/skill-store.ts";
import { createSkillSaveMethods } from "./skill-service-save.ts";
import {
  bindingMapFor,
  toCheckoutDetail,
  toCheckoutSummary,
  toOfficialDetail,
  toOfficialSummary,
  toStoredSummary,
} from "./skill-service-summaries.ts";
import { createSkillTransferMethods } from "./skill-service-transfer.ts";

export type SkillServiceErrorCode =
  | "skill_not_found"
  | "official_skill_read_only"
  | "checkout_skill_read_only"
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
    readonly checkoutRoot?: string | undefined;
  }): SkillSummary[];
  getSkill(
    slugOrId: string,
    options?: {
      readonly botId?: string | undefined;
      readonly checkoutRoot?: string | undefined;
    },
  ): SkillDetail | undefined;
  getSkillCatalog(options?: {
    readonly botId?: string | undefined;
    readonly checkoutRoot?: string | undefined;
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
  discoverCheckoutSkills(checkoutRoot: string): SkillSummary[];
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
    readonly checkoutRoot?: string | undefined;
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
    readonly checkoutRoot?: string | undefined;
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

    // 3. Optional read-only checkout `.agents/skills` discovery
    if (opts?.checkoutRoot) {
      for (const ws of options.files.discoverCheckoutSkills(opts.checkoutRoot)) {
        if (seenSlugs.has(ws.slug)) continue;
        results.push(toCheckoutSummary(ws));
        seenSlugs.add(ws.slug);
      }
    }

    return results;
  }

  function getSkill(
    slugOrId: string,
    opts?: {
      readonly botId?: string | undefined;
      readonly checkoutRoot?: string | undefined;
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

    if (opts?.checkoutRoot) {
      const wsSlug = slugOrId.startsWith("checkout:")
        ? slugOrId.slice("checkout:".length)
        : slugOrId;
      const ws = options.files
        .discoverCheckoutSkills(opts.checkoutRoot)
        .find((item) => item.slug === wsSlug || item.id === slugOrId);
      if (ws) return toCheckoutDetail(ws);
    }

    return undefined;
  }

  function getSkillCatalog(opts?: {
    readonly botId?: string | undefined;
    readonly checkoutRoot?: string | undefined;
    readonly maxTokens?: number | undefined;
    readonly maxEntries?: number | undefined;
  }): SkillCatalogSnapshot {
    const skills = listSkills({
      ...(opts?.botId !== undefined && { botId: opts.botId }),
      ...(opts?.checkoutRoot !== undefined && { checkoutRoot: opts.checkoutRoot }),
    });
    const buildOpts: BuildSkillCatalogOptions = {
      ...(opts?.maxTokens !== undefined && { maxTokens: opts.maxTokens }),
      ...(opts?.maxEntries !== undefined && { maxEntries: opts.maxEntries }),
    };
    return buildSkillCatalog(skills, buildOpts);
  }

  function listVersions(skillId: string): SkillVersionRecord[] {
    return options.store.listVersions(skillId);
  }

  function discoverCheckoutSkills(checkoutRoot: string): SkillSummary[] {
    return options.files.discoverCheckoutSkills(checkoutRoot).map(toCheckoutSummary);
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
    readonly checkoutRoot?: string | undefined;
  }): RunSkillMountResult {
    const skills = listSkills({
      botId: input.botId,
      ...(input.checkoutRoot !== undefined && { checkoutRoot: input.checkoutRoot }),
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
        ...(input.checkoutRoot !== undefined && { checkoutRoot: input.checkoutRoot }),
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

  const saveMethods = createSkillSaveMethods({
    store: options.store,
    files: options.files,
    clock,
    options,
    findOfficial,
    toStoredDetail,
    syncStoredSkillToDisk,
    bindingMapFor,
    toOfficialSummary,
    toStoredSummary,
  });
  const transferMethods = createSkillTransferMethods({
    store: options.store,
    files: options.files,
    clock,
    options,
    findOfficial,
    toStoredDetail,
    syncAllActiveSkillsToDisk,
    syncStoredSkillToDisk,
    bindingMapFor,
    getSkill,
  });

  return {
    store: options.store,
    files: options.files,
    syncAllActiveSkillsToDisk,
    bindPresetOfficialSkill,
    deleteBotBindings,
    listSkills,
    getSkillCatalog,
    getSkill,
    listVersions,
    discoverCheckoutSkills,
    previewCascadeRevocation,
    executeCascadeRevocation,
    mountSkillsForRun,
    cleanupRunMount,
    ...saveMethods,
    ...transferMethods,
  };
}
