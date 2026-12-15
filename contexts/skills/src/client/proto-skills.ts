import { createDaemonRpcClient, SkillsService, type DaemonRpcClient } from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";

import type { SkillApiTransport } from "../client.ts";
import {
  deleteSkillRequestSchema,
  discoverCheckoutSkillsRequestSchema,
  executeRevocationRequestSchema,
  exportSkillRequestSchema,
  forkOfficialSkillRequestSchema,
  getSkillCatalogRequestSchema,
  getSkillRequestSchema,
  importSkillRequestSchema,
  listSkillsRequestSchema,
  listSkillVersionsRequestSchema,
  previewRevocationRequestSchema,
  saveSkillRequestSchema,
  SKILL_API_PATHS,
  toggleSkillRequestSchema,
  type SkillReferenceFile,
} from "../contract.ts";
import {
  decodeProtoDeleteSkillResponse,
  decodeProtoDiscoverCheckoutSkillsResponse,
  decodeProtoExecuteRevocationResponse,
  decodeProtoExportSkillResponse,
  decodeProtoForkOfficialSkillResponse,
  decodeProtoGetSkillCatalogResponse,
  decodeProtoGetSkillResponse,
  decodeProtoImportSkillResponse,
  decodeProtoListSkillsResponse,
  decodeProtoListSkillVersionsResponse,
  decodeProtoPreviewRevocationResponse,
  decodeProtoSaveSkillResponse,
  decodeProtoToggleSkillResponse,
  mapSkillRpcError,
} from "./proto-skills-codec.ts";

export {
  decodeProtoDeleteSkillResponse,
  decodeProtoDiscoverCheckoutSkillsResponse,
  decodeProtoExecuteRevocationResponse,
  decodeProtoExportSkillResponse,
  decodeProtoForkOfficialSkillResponse,
  decodeProtoGetSkillCatalogResponse,
  decodeProtoGetSkillResponse,
  decodeProtoImportSkillResponse,
  decodeProtoListSkillsResponse,
  decodeProtoListSkillVersionsResponse,
  decodeProtoPreviewRevocationResponse,
  decodeProtoSaveSkillResponse,
  decodeProtoSkillCatalogSnapshot,
  decodeProtoSkillDetail,
  decodeProtoSkillSummary,
  decodeProtoSkillVersion,
  decodeProtoToggleSkillResponse,
  mapProtoSkillErrorToHttpReply,
  ProtoSkillRpcError,
  type ProtoSkillHttpReply,
} from "./proto-skills-codec.ts";

/** All 13 Skills API paths served by `sigo.skills.v1.SkillsService` in `sigo-runtime`. */
export const PROTO_SKILL_PATHS: ReadonlySet<string> = new Set([
  SKILL_API_PATHS.list,
  SKILL_API_PATHS.get,
  SKILL_API_PATHS.save,
  SKILL_API_PATHS.delete,
  SKILL_API_PATHS.toggle,
  SKILL_API_PATHS.forkOfficial,
  SKILL_API_PATHS.importSkill,
  SKILL_API_PATHS.exportSkill,
  SKILL_API_PATHS.previewRevocation,
  SKILL_API_PATHS.executeRevocation,
  SKILL_API_PATHS.listVersions,
  SKILL_API_PATHS.discoverCheckout,
  SKILL_API_PATHS.catalog,
]);

function encodeReference(ref: SkillReferenceFile): {
  path: string;
  content: string;
  sha256?: string;
} {
  if (ref.sha256 !== undefined) {
    return { path: ref.path, content: ref.content, sha256: ref.sha256 };
  }
  return { path: ref.path, content: ref.content };
}

/** Invoke a `SkillsService` Protobuf RPC corresponding to a `/api/skills/*` contract route. */
export async function callProtoSkillRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const callOptions = signal ? { signal } : undefined;
  try {
    if (path === SKILL_API_PATHS.list) {
      const req = listSkillsRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.listSkills,
        {
          ...(req.botId !== undefined && { botId: req.botId }),
          ...(req.checkoutRoot !== undefined && { checkoutRoot: req.checkoutRoot }),
        },
        callOptions,
      );
      return decodeProtoListSkillsResponse(resp);
    }
    if (path === SKILL_API_PATHS.get) {
      const req = getSkillRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.getSkill,
        {
          slugOrId: req.slugOrId,
          ...(req.botId !== undefined && { botId: req.botId }),
          ...(req.checkoutRoot !== undefined && { checkoutRoot: req.checkoutRoot }),
        },
        callOptions,
      );
      return decodeProtoGetSkillResponse(resp);
    }
    if (path === SKILL_API_PATHS.save) {
      const req = saveSkillRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.saveSkill,
        {
          slug: req.slug,
          name: req.name,
          description: req.description,
          body: req.body,
          references: (req.references ?? []).map(encodeReference),
          ...(req.userAuthoredDescription !== undefined && {
            userAuthoredDescription: req.userAuthoredDescription,
          }),
          ...(req.botId !== undefined && { botId: req.botId }),
        },
        callOptions,
      );
      return decodeProtoSaveSkillResponse(resp);
    }
    if (path === SKILL_API_PATHS.delete) {
      const req = deleteSkillRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.deleteSkill,
        { skillId: req.skillId },
        callOptions,
      );
      return decodeProtoDeleteSkillResponse(resp);
    }
    if (path === SKILL_API_PATHS.toggle) {
      const req = toggleSkillRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.toggleSkill,
        {
          skillRef: req.skillRef,
          enabled: req.enabled,
          ...(req.botId !== undefined && { botId: req.botId }),
        },
        callOptions,
      );
      return decodeProtoToggleSkillResponse(resp);
    }
    if (path === SKILL_API_PATHS.forkOfficial) {
      const req = forkOfficialSkillRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.forkOfficialSkill,
        {
          officialSlug: req.officialSlug,
          ...(req.newSlug !== undefined && { newSlug: req.newSlug }),
          ...(req.name !== undefined && { name: req.name }),
          ...(req.botId !== undefined && { botId: req.botId }),
        },
        callOptions,
      );
      return decodeProtoForkOfficialSkillResponse(resp);
    }
    if (path === SKILL_API_PATHS.importSkill) {
      const req = importSkillRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.importSkill,
        {
          ...(req.slug !== undefined && { slug: req.slug }),
          ...(req.name !== undefined && { name: req.name }),
          ...(req.description !== undefined && { description: req.description }),
          ...(req.skillMarkdown !== undefined && { skillMarkdown: req.skillMarkdown }),
          references: (req.references ?? []).map(encodeReference),
          ...(req.directoryPath !== undefined && { directoryPath: req.directoryPath }),
          ...(req.sourceLabel !== undefined && { sourceLabel: req.sourceLabel }),
          ...(req.userAuthoredDescription !== undefined && {
            userAuthoredDescription: req.userAuthoredDescription,
          }),
          ...(req.botId !== undefined && { botId: req.botId }),
        },
        callOptions,
      );
      return decodeProtoImportSkillResponse(resp);
    }
    if (path === SKILL_API_PATHS.exportSkill) {
      const req = exportSkillRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.exportSkill,
        {
          slugOrId: req.slugOrId,
          ...(req.targetDirectory !== undefined && { targetDirectory: req.targetDirectory }),
        },
        callOptions,
      );
      return decodeProtoExportSkillResponse(resp);
    }
    if (path === SKILL_API_PATHS.previewRevocation) {
      const req = previewRevocationRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.previewRevocation,
        {
          skillId: req.skillId,
          ...(req.versionId !== undefined && { versionId: req.versionId }),
        },
        callOptions,
      );
      return decodeProtoPreviewRevocationResponse(resp);
    }
    if (path === SKILL_API_PATHS.executeRevocation) {
      const req = executeRevocationRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.executeRevocation,
        {
          skillId: req.skillId,
          ...(req.versionId !== undefined && { versionId: req.versionId }),
          ...(req.reason !== undefined && { reason: req.reason }),
        },
        callOptions,
      );
      return decodeProtoExecuteRevocationResponse(resp);
    }
    if (path === SKILL_API_PATHS.listVersions) {
      const req = listSkillVersionsRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.listSkillVersions,
        { skillId: req.skillId },
        callOptions,
      );
      return decodeProtoListSkillVersionsResponse(resp);
    }
    if (path === SKILL_API_PATHS.discoverCheckout) {
      const req = discoverCheckoutSkillsRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.discoverCheckoutSkills,
        { checkoutRoot: req.checkoutRoot },
        callOptions,
      );
      return decodeProtoDiscoverCheckoutSkillsResponse(resp);
    }
    if (path === SKILL_API_PATHS.catalog) {
      const req = getSkillCatalogRequestSchema.parse(body);
      const resp = await rpc.unary(
        SkillsService.method.getSkillCatalog,
        {
          ...(req.botId !== undefined && { botId: req.botId }),
          ...(req.checkoutRoot !== undefined && { checkoutRoot: req.checkoutRoot }),
          ...(req.maxTokens !== undefined && { maxTokens: req.maxTokens }),
        },
        callOptions,
      );
      return decodeProtoGetSkillCatalogResponse(resp);
    }
  } catch (error) {
    mapSkillRpcError(error);
  }
  throw new Error(`Unsupported proto Skill route: ${path}`);
}

/** Create a `SkillApiTransport` routing all 13 `/api/skills/*` routes over `sigo.skills.v1.SkillsService`. */
export function createProtoSkillTransport(
  openCarrier: (signal?: AbortSignal) => Carrier | Promise<Carrier>,
  fallback: SkillApiTransport,
): SkillApiTransport {
  return {
    async postJson(path, body, signal) {
      if (!PROTO_SKILL_PATHS.has(path)) {
        return fallback.postJson(path, body, signal);
      }
      const carrier = await openCarrier(signal);
      const session = await openLocalSession(carrier, "initiator");
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      try {
        return await callProtoSkillRoute(rpc, path, body, signal);
      } finally {
        rpc.dispose();
        session.close();
      }
    },
  };
}
