import {
  type OfficialSkillDefinition,
  type SkillDetail,
  type SkillSummary,
  type SkillVersionRecord,
} from "../contract.ts";
import { isSkillCatalogEligible } from "../domain/catalog.ts";
import type { CheckoutSkillRecord } from "../infrastructure/skill-file-store.ts";
import type { BotSkillBindingRow, StoredSkillRow } from "../infrastructure/skill-store.ts";

export function bindingMapFor(bindings: readonly BotSkillBindingRow[]): Map<string, boolean> {
  return new Map(bindings.map((row) => [row.skillRef, row.enabled]));
}

export function toOfficialSummary(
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

export function toOfficialDetail(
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

export function toCheckoutSummary(record: CheckoutSkillRecord): SkillSummary {
  const base = {
    id: record.id,
    slug: record.slug,
    name: record.name,
    description: record.description,
    userAuthoredDescription: true,
    sourceKind: "checkout" as const,
    trustStatus: "trusted" as const,
    tainted: false,
    enabled: true,
    enabledForBot: true,
    activeVersionNumber: 1,
    versionCount: 1,
    referenceCount: record.references.length,
    readOnly: true,
    checkoutPath: record.checkoutPath,
    createdAt: record.updatedAt,
    updatedAt: record.updatedAt,
  };
  return {
    ...base,
    inCatalog: isSkillCatalogEligible(base),
  };
}

export function toCheckoutDetail(record: CheckoutSkillRecord): SkillDetail {
  return {
    ...toCheckoutSummary(record),
    skillMarkdown: record.skillMarkdown,
    references: record.references,
    versions: [],
  };
}

export function toStoredSummary(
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
