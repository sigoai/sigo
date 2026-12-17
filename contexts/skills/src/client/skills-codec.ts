import type {
  AffectedRevocationSkill as ProtoAffectedRevocationSkill,
  CascadeRevocationPreview as ProtoCascadeRevocationPreview,
  CascadeRevocationResult as ProtoCascadeRevocationResult,
  DeleteSkillResponse as ProtoDeleteSkillResponse,
  DiscoverCheckoutSkillsResponse as ProtoDiscoverCheckoutSkillsResponse,
  ExecuteRevocationResponse as ProtoExecuteRevocationResponse,
  ExportSkillResponse as ProtoExportSkillResponse,
  ForkOfficialSkillResponse as ProtoForkOfficialSkillResponse,
  GetSkillCatalogResponse as ProtoGetSkillCatalogResponse,
  GetSkillResponse as ProtoGetSkillResponse,
  ImportSkillResponse as ProtoImportSkillResponse,
  ListSkillsResponse as ProtoListSkillsResponse,
  ListSkillVersionsResponse as ProtoListSkillVersionsResponse,
  PreviewRevocationResponse as ProtoPreviewRevocationResponse,
  SaveSkillResponse as ProtoSaveSkillResponse,
  SkillBundle as ProtoSkillBundle,
  SkillCatalogEntry as ProtoSkillCatalogEntry,
  SkillCatalogSnapshot as ProtoSkillCatalogSnapshot,
  SkillDetail as ProtoSkillDetail,
  SkillReferenceFile as ProtoSkillReferenceFile,
  SkillSummary as ProtoSkillSummary,
  SkillVersionRecord as ProtoSkillVersionRecord,
  ToggleSkillResponse as ProtoToggleSkillResponse,
} from "@sigo/daemon-protocol";

import {
  skillCreatorSchema,
  skillSourceKindSchema,
  skillTrustStatusSchema,
  type AffectedRevocationSkill,
  type CascadeRevocationPreview,
  type CascadeRevocationResult,
  type DeleteSkillResponse,
  type DiscoverCheckoutSkillsResponse,
  type ExecuteRevocationResponse,
  type ExportSkillResponse,
  type ForkOfficialSkillResponse,
  type GetSkillCatalogResponse,
  type GetSkillResponse,
  type ImportSkillResponse,
  type ListSkillsResponse,
  type ListSkillVersionsResponse,
  type PreviewRevocationResponse,
  type SaveSkillResponse,
  type SkillBundle,
  type SkillCatalogEntry,
  type SkillCatalogSnapshot,
  type SkillDetail,
  type SkillReferenceFile,
  type SkillSummary,
  type SkillVersionRecord,
  type ToggleSkillResponse,
} from "../contract.ts";

function decodeReference(ref: ProtoSkillReferenceFile): SkillReferenceFile {
  return {
    path: ref.path,
    content: ref.content,
    ...(ref.sha256 !== undefined && ref.sha256.length > 0 && { sha256: ref.sha256 }),
  };
}

export function decodeSkillVersion(proto: ProtoSkillVersionRecord): SkillVersionRecord {
  return {
    id: proto.id,
    skillId: proto.skillId,
    versionNumber: proto.versionNumber,
    contentSha256: proto.contentSha256,
    name: proto.name,
    description: proto.description,
    userAuthoredDescription: proto.userAuthoredDescription,
    skillMarkdown: proto.skillMarkdown,
    references: proto.references.map(decodeReference),
    sourceKind: skillSourceKindSchema.parse(proto.sourceKind),
    tainted: proto.tainted,
    ...(proto.taintSource !== undefined && { taintSource: proto.taintSource }),
    ...(proto.originTurnId !== undefined && { originTurnId: proto.originTurnId }),
    ...(proto.parentVersionId !== undefined && { parentVersionId: proto.parentVersionId }),
    ...(proto.derivedFromSkillId !== undefined && {
      derivedFromSkillId: proto.derivedFromSkillId,
    }),
    ...(proto.derivedFromVersionId !== undefined && {
      derivedFromVersionId: proto.derivedFromVersionId,
    }),
    createdBy: skillCreatorSchema.parse(proto.createdBy),
    createdAt: proto.createdAt,
    ...(proto.hasRevokedAt && { revokedAt: proto.revokedAt }),
    ...(proto.revocationId !== undefined && { revocationId: proto.revocationId }),
  };
}

export function decodeSkillSummary(proto: ProtoSkillSummary): SkillSummary {
  return {
    id: proto.id,
    slug: proto.slug,
    name: proto.name,
    description: proto.description,
    userAuthoredDescription: proto.userAuthoredDescription,
    sourceKind: skillSourceKindSchema.parse(proto.sourceKind),
    trustStatus: skillTrustStatusSchema.parse(proto.trustStatus),
    tainted: proto.tainted,
    ...(proto.taintSource !== undefined && { taintSource: proto.taintSource }),
    ...(proto.officialVersion !== undefined && { officialVersion: proto.officialVersion }),
    ...(proto.forkedFromOfficialSlug !== undefined && {
      forkedFromOfficialSlug: proto.forkedFromOfficialSlug,
    }),
    enabled: proto.enabled,
    enabledForBot: proto.enabledForBot,
    inCatalog: proto.inCatalog,
    ...(proto.activeVersionId !== undefined && { activeVersionId: proto.activeVersionId }),
    activeVersionNumber: proto.activeVersionNumber,
    versionCount: proto.versionCount,
    referenceCount: proto.referenceCount,
    readOnly: proto.readOnly,
    ...(proto.checkoutPath !== undefined && { checkoutPath: proto.checkoutPath }),
    createdAt: proto.createdAt,
    updatedAt: proto.updatedAt,
  };
}

export function decodeSkillDetail(proto: ProtoSkillDetail | undefined): SkillDetail {
  if (!proto?.summary) {
    throw new Error("SkillsService response omitted SkillDetail.summary.");
  }
  return {
    ...decodeSkillSummary(proto.summary),
    skillMarkdown: proto.skillMarkdown,
    references: proto.references.map(decodeReference),
    versions: proto.versions.map(decodeSkillVersion),
  };
}

function decodeCatalogEntry(proto: ProtoSkillCatalogEntry): SkillCatalogEntry {
  return {
    id: proto.id,
    slug: proto.slug,
    name: proto.name,
    description: proto.description,
    sourceKind: skillSourceKindSchema.parse(proto.sourceKind),
    tainted: proto.tainted,
    readOnly: proto.readOnly,
  };
}

export function decodeSkillCatalogSnapshot(
  proto: ProtoSkillCatalogSnapshot | undefined,
): SkillCatalogSnapshot {
  if (!proto) {
    throw new Error("SkillsService response omitted SkillCatalogSnapshot.");
  }
  return {
    entries: proto.entries.map(decodeCatalogEntry),
    excludedTaintedCount: proto.excludedTaintedCount,
    truncatedCount: proto.truncatedCount,
    estimatedTokens: proto.estimatedTokens,
    maxTokens: proto.maxTokens,
    promptText: proto.promptText,
  };
}

function decodeSkillBundle(proto: ProtoSkillBundle | undefined): SkillBundle {
  if (!proto) {
    throw new Error("SkillsService ExportSkillResponse omitted bundle.");
  }
  return {
    formatVersion: 1,
    slug: proto.slug,
    name: proto.name,
    description: proto.description,
    skillMarkdown: proto.skillMarkdown,
    references: proto.references.map(decodeReference),
    ...(proto.sourceKind !== undefined && {
      sourceKind: skillSourceKindSchema.parse(proto.sourceKind),
    }),
    ...(proto.tainted !== undefined && { tainted: proto.tainted }),
    ...(proto.taintSource !== undefined && { taintSource: proto.taintSource }),
    ...(proto.userAuthoredDescription !== undefined && {
      userAuthoredDescription: proto.userAuthoredDescription,
    }),
    ...(proto.forkedFromOfficialSlug !== undefined && {
      forkedFromOfficialSlug: proto.forkedFromOfficialSlug,
    }),
  };
}

function decodeAffectedSkill(proto: ProtoAffectedRevocationSkill): AffectedRevocationSkill {
  return {
    skillId: proto.skillId,
    slug: proto.slug,
    name: proto.name,
    currentVersionId: proto.currentVersionId,
    currentVersionNumber: proto.currentVersionNumber,
    action: proto.action === "revert" ? "revert" : "disable",
    ...(proto.revertToVersionId !== undefined && { revertToVersionId: proto.revertToVersionId }),
    ...(proto.revertToVersionNumber !== undefined && {
      revertToVersionNumber: proto.revertToVersionNumber,
    }),
    depth: proto.depth,
    ...(proto.taintSource !== undefined && { taintSource: proto.taintSource }),
  };
}

function decodeRevocationPreview(
  proto: ProtoCascadeRevocationPreview | undefined,
): CascadeRevocationPreview {
  if (!proto) {
    throw new Error("SkillsService PreviewRevocationResponse omitted preview.");
  }
  return {
    rootSkillId: proto.rootSkillId,
    rootSlug: proto.rootSlug,
    ...(proto.rootVersionId !== undefined && { rootVersionId: proto.rootVersionId }),
    affectedSkills: proto.affectedSkills.map(decodeAffectedSkill),
    totalAffected: proto.totalAffected,
  };
}

function decodeRevocationResult(
  proto: ProtoCascadeRevocationResult | undefined,
): CascadeRevocationResult {
  if (!proto) {
    throw new Error("SkillsService ExecuteRevocationResponse omitted result.");
  }
  return {
    revocationId: proto.revocationId,
    rootSkillId: proto.rootSkillId,
    rootSlug: proto.rootSlug,
    revertedCount: proto.revertedCount,
    disabledCount: proto.disabledCount,
    affectedSkills: proto.affectedSkills.map(decodeAffectedSkill),
    executedAt: proto.executedAt,
  };
}

export function decodeListSkillsResponse(resp: ProtoListSkillsResponse): ListSkillsResponse {
  return {
    skills: resp.skills.map(decodeSkillSummary),
    catalog: decodeSkillCatalogSnapshot(resp.catalog),
  };
}

export function decodeGetSkillResponse(resp: ProtoGetSkillResponse): GetSkillResponse {
  return {
    skill: decodeSkillDetail(resp.skill),
  };
}

export function decodeSaveSkillResponse(resp: ProtoSaveSkillResponse): SaveSkillResponse {
  if (!resp.version) throw new Error("SkillsService SaveSkillResponse omitted version.");
  return {
    skill: decodeSkillDetail(resp.skill),
    version: decodeSkillVersion(resp.version),
  };
}

export function decodeDeleteSkillResponse(resp: ProtoDeleteSkillResponse): DeleteSkillResponse {
  return {
    deleted: resp.deleted,
    skillId: resp.skillId,
  };
}

export function decodeToggleSkillResponse(resp: ProtoToggleSkillResponse): ToggleSkillResponse {
  if (!resp.skill) throw new Error("SkillsService ToggleSkillResponse omitted skill.");
  return {
    skill: decodeSkillSummary(resp.skill),
  };
}

export function decodeForkOfficialSkillResponse(
  resp: ProtoForkOfficialSkillResponse,
): ForkOfficialSkillResponse {
  if (!resp.version) throw new Error("SkillsService ForkOfficialSkillResponse omitted version.");
  return {
    skill: decodeSkillDetail(resp.skill),
    version: decodeSkillVersion(resp.version),
  };
}

export function decodeImportSkillResponse(resp: ProtoImportSkillResponse): ImportSkillResponse {
  if (!resp.version) throw new Error("SkillsService ImportSkillResponse omitted version.");
  return {
    skill: decodeSkillDetail(resp.skill),
    version: decodeSkillVersion(resp.version),
  };
}

export function decodeExportSkillResponse(resp: ProtoExportSkillResponse): ExportSkillResponse {
  return {
    bundle: decodeSkillBundle(resp.bundle),
    ...(resp.exportedPath !== undefined && { exportedPath: resp.exportedPath }),
  };
}

export function decodePreviewRevocationResponse(
  resp: ProtoPreviewRevocationResponse,
): PreviewRevocationResponse {
  return {
    preview: decodeRevocationPreview(resp.preview),
  };
}

export function decodeExecuteRevocationResponse(
  resp: ProtoExecuteRevocationResponse,
): ExecuteRevocationResponse {
  return {
    result: decodeRevocationResult(resp.result),
  };
}

export function decodeListSkillVersionsResponse(
  resp: ProtoListSkillVersionsResponse,
): ListSkillVersionsResponse {
  return {
    versions: resp.versions.map(decodeSkillVersion),
  };
}

export function decodeDiscoverCheckoutSkillsResponse(
  resp: ProtoDiscoverCheckoutSkillsResponse,
): DiscoverCheckoutSkillsResponse {
  return {
    checkoutRoot: resp.checkoutRoot,
    skills: resp.skills.map(decodeSkillSummary),
  };
}

export function decodeGetSkillCatalogResponse(
  resp: ProtoGetSkillCatalogResponse,
): GetSkillCatalogResponse {
  return {
    catalog: decodeSkillCatalogSnapshot(resp.catalog),
  };
}
