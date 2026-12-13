import { SkillServiceError } from "./skill-service.ts";
export interface SkillSaveOperationsApi {
  saveSkill(input: SaveSkillRequest): SaveSkillResponse;
  saveSkillFromTurn(input: SaveSkillFromTurnInput): SaveSkillResponse;
  forkOfficialSkill(input: ForkOfficialSkillRequest): ForkOfficialSkillResponse;
  toggleSkill(input: ToggleSkillRequest): SkillSummary;
  deleteSkill(skillId: string): boolean;
}

import {
  formatSkillMarkdown,
  getOfficialSkill,
  isOfficialSkillSlug,
  parseSkillMarkdown,
  type ForkOfficialSkillRequest,
  type ForkOfficialSkillResponse,
  type OfficialSkillDefinition,
  type SaveSkillRequest,
  type SaveSkillResponse,
  type SkillDetail,
  type SkillSummary,
  type SkillVersionRecord,
  type ToggleSkillRequest,
} from "../contract.ts";
import type { SaveSkillFromTurnInput } from "./skill-service.ts";

export interface Deps {
  readonly store: import("../infrastructure/skill-store.ts").SkillStore;
  readonly files: import("../infrastructure/skill-file-store.ts").SkillFileStore;
  readonly clock: () => number;
  readonly options: import("./skill-service.ts").SkillServiceOptions;
  readonly findOfficial: (slugOrId: string) => OfficialSkillDefinition | undefined;
  readonly toStoredDetail: (
    row: import("../infrastructure/skill-store.ts").StoredSkillRow,
    botBindings?: ReadonlyMap<string, boolean>,
  ) => SkillDetail;
  readonly syncStoredSkillToDisk: (
    row: import("../infrastructure/skill-store.ts").StoredSkillRow,
  ) => void;
  readonly bindingMapFor: (
    bindings: readonly import("../infrastructure/skill-store.ts").BotSkillBindingRow[],
  ) => Map<string, boolean>;
  readonly toOfficialSummary: (
    skill: OfficialSkillDefinition,
    bindings: ReadonlyMap<string, boolean>,
  ) => SkillSummary;
  readonly toStoredSummary: (
    row: import("../infrastructure/skill-store.ts").StoredSkillRow,
    versions: readonly SkillVersionRecord[],
    bindings?: ReadonlyMap<string, boolean>,
  ) => SkillSummary;
}

export function createSkillSaveMethods(deps: Deps): SkillSaveOperationsApi {
  const {
    store,
    files,
    clock,
    findOfficial,
    toStoredDetail,
    syncStoredSkillToDisk,
    bindingMapFor,
    toOfficialSummary,
    toStoredSummary,
  } = deps;
  function saveSkill(input: SaveSkillRequest): SaveSkillResponse {
    if (isOfficialSkillSlug(input.slug)) {
      throw new SkillServiceError(
        "official_skill_read_only",
        `Official skill "${input.slug}" is read-only. Fork it into an editable skill first.`,
      );
    }
    const timestamp = clock();
    const existing = store.getSkillBySlug(input.slug);
    const skillMarkdown = formatSkillMarkdown({
      name: input.name,
      description: input.description,
      body: input.body,
    });
    const references = input.references ?? [];

    const committed = store.sqlite.transaction((tx) => {
      const res = store.commitSkillVersion(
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
        store.setBotBinding(input.botId, `skill:${res.skill.id}`, true, timestamp, tx);
      }
      return res;
    });

    syncStoredSkillToDisk(committed.skill);
    const botBindings = input.botId ? bindingMapFor(store.listBotBindings(input.botId)) : undefined;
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
    const existing = store.getSkillBySlug(input.slug);
    const skillMarkdown = formatSkillMarkdown({
      name: input.name,
      description: input.description,
      body: input.body,
    });
    const references = input.references ?? [];
    const isTainted = input.tainted || existing?.tainted === true;

    const committed = store.sqlite.transaction((tx) => {
      const res = store.commitSkillVersion(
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
      store.setBotBinding(input.botId, `skill:${res.skill.id}`, true, timestamp, tx);
      return res;
    });

    syncStoredSkillToDisk(committed.skill);
    const botBindings = bindingMapFor(store.listBotBindings(input.botId));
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
    if (!input.newSlug && store.getSkillBySlug(targetSlug)) {
      let suffix = 2;
      while (store.getSkillBySlug(`${official.slug}-custom-${suffix}`)) {
        suffix += 1;
      }
      targetSlug = `${official.slug}-custom-${suffix}`;
    } else if (store.getSkillBySlug(targetSlug)) {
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

    const committed = store.sqlite.transaction((tx) => {
      const res = store.commitSkillVersion(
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
        store.setBotBinding(input.botId, `skill:${res.skill.id}`, true, timestamp, tx);
        // Disable the Official reference for this Bot so the editable fork supersedes it cleanly.
        store.setBotBinding(input.botId, official.id, false, timestamp, tx);
      }
      return res;
    });

    syncStoredSkillToDisk(committed.skill);
    const botBindings = input.botId ? bindingMapFor(store.listBotBindings(input.botId)) : undefined;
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
      store.setBotBinding(input.botId, official.id, input.enabled, timestamp);
      const botBindings = bindingMapFor(store.listBotBindings(input.botId));
      return toOfficialSummary(official, botBindings);
    }

    const cleanId = input.skillRef.startsWith("skill:")
      ? input.skillRef.slice("skill:".length)
      : input.skillRef;
    const row = store.getSkillById(cleanId) ?? store.getSkillBySlug(cleanId);
    if (!row) {
      throw new SkillServiceError("skill_not_found", `Skill "${input.skillRef}" not found.`);
    }

    if (input.botId) {
      store.setBotBinding(input.botId, `skill:${row.id}`, input.enabled, timestamp);
      // If turning on for a Bot while globally disabled, also re-enable the skill and sync disk.
      const latest =
        input.enabled && !row.enabled
          ? (store.setSkillEnabled(row.id, true, timestamp) ?? row)
          : row;
      syncStoredSkillToDisk(latest);
      const botBindings = bindingMapFor(store.listBotBindings(input.botId));
      return toStoredSummary(latest, store.listVersions(latest.id), botBindings);
    }

    const updated = store.setSkillEnabled(row.id, input.enabled, timestamp);
    if (!updated) {
      throw new SkillServiceError("skill_not_found", `Skill "${input.skillRef}" not found.`);
    }
    syncStoredSkillToDisk(updated);
    return toStoredSummary(updated, store.listVersions(updated.id));
  }

  function deleteSkill(skillId: string): boolean {
    const existing = store.getSkillById(skillId) ?? store.getSkillBySlug(skillId);
    if (!existing) return false;
    const deleted = store.deleteSkill(existing.id);
    if (deleted) {
      files.removeSyncedSkill(existing.slug);
    }
    return deleted;
  }

  return { saveSkill, saveSkillFromTurn, forkOfficialSkill, toggleSkill, deleteSkill };
}
