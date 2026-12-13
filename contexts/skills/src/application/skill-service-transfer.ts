import type { StoredSkillRow } from "../infrastructure/skill-store.ts";
import { SkillServiceError, type SkillsMigrationBundle } from "./skill-service.ts";
export interface SkillTransferOperationsApi {
  importSkill(input: ImportSkillRequest): ImportSkillResponse;
  exportSkill(slugOrId: string, targetDirectory?: string): ExportSkillResponse;
  exportMigrationBundle(botId?: string): SkillsMigrationBundle;
  importMigrationBundle(
    bundle: SkillsMigrationBundle,
    targetBotId?: string,
    externalTx?: SqliteExecutor,
  ): { readonly importedCount: number; readonly boundCount: number };
}

import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  formatSkillMarkdown,
  isOfficialSkillSlug,
  normalizeSkillSlug,
  parseSkillMarkdown,
  type ExportSkillResponse,
  type ImportSkillRequest,
  type ImportSkillResponse,
  type OfficialSkillDefinition,
  type SkillBundle,
  type SkillDetail,
} from "../contract.ts";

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
  readonly syncAllActiveSkillsToDisk: () => void;
  readonly bindingMapFor: (
    bindings: readonly import("../infrastructure/skill-store.ts").BotSkillBindingRow[],
  ) => Map<string, boolean>;
  readonly getSkill: (slugOrId: string) => SkillDetail | undefined;
}

export function createSkillTransferMethods(deps: Deps): SkillTransferOperationsApi {
  const { store, files, clock, toStoredDetail, syncStoredSkillToDisk, bindingMapFor, getSkill } =
    deps;
  function importSkill(input: ImportSkillRequest): ImportSkillResponse {
    let bundle: SkillBundle;
    if (input.directoryPath) {
      try {
        bundle = files.importDirectory(input.directoryPath);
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

    const committed = store.sqlite.transaction((tx) => {
      const res = store.commitSkillVersion(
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
      ? files.exportDirectory(bundle, targetDirectory)
      : undefined;
    return {
      bundle,
      ...(exportedPath !== undefined && { exportedPath }),
    };
  }

  function exportMigrationBundle(botId?: string): SkillsMigrationBundle {
    const persisted = store.listSkills();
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
    const rawBindings = botId ? store.listBotBindings(botId) : [];
    const bindings = rawBindings.map((row) => {
      if (row.skillRef.startsWith("skill:")) {
        const skillId = row.skillRef.slice("skill:".length);
        const skill = store.getSkillById(skillId);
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
        const committed = store.commitSkillVersion(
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
            const id = idBySlug.get(slug) ?? store.getSkillBySlug(slug, tx)?.id;
            if (!id) continue;
            resolvedRef = `skill:${id}`;
          }
          store.setBotBinding(targetBotId, resolvedRef, binding.enabled, timestamp, tx);
          boundCount += 1;
        }
      }
    };

    if (externalTx) {
      runImport(externalTx);
    } else {
      store.sqlite.transaction(runImport);
    }

    for (const skill of importedSkills) {
      syncStoredSkillToDisk(skill);
    }

    return { importedCount: importedSkills.length, boundCount };
  }

  return { importSkill, exportSkill, exportMigrationBundle, importMigrationBundle };
}
