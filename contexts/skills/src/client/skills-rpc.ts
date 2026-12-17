import { SkillsService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import type {
  DeleteSkillRequest,
  DeleteSkillResponse,
  DiscoverCheckoutSkillsRequest,
  DiscoverCheckoutSkillsResponse,
  ExecuteRevocationRequest,
  ExecuteRevocationResponse,
  ExportSkillRequest,
  ExportSkillResponse,
  ForkOfficialSkillRequest,
  ForkOfficialSkillResponse,
  GetSkillCatalogRequest,
  GetSkillCatalogResponse,
  GetSkillRequest,
  GetSkillResponse,
  ImportSkillRequest,
  ImportSkillResponse,
  ListSkillVersionsRequest,
  ListSkillVersionsResponse,
  ListSkillsRequest,
  ListSkillsResponse,
  PreviewRevocationRequest,
  PreviewRevocationResponse,
  SaveSkillRequest,
  SaveSkillResponse,
  SkillReferenceFile,
  ToggleSkillRequest,
  ToggleSkillResponse,
} from "../contract.ts";
import {
  decodeDeleteSkillResponse,
  decodeDiscoverCheckoutSkillsResponse,
  decodeExecuteRevocationResponse,
  decodeExportSkillResponse,
  decodeForkOfficialSkillResponse,
  decodeGetSkillCatalogResponse,
  decodeGetSkillResponse,
  decodeImportSkillResponse,
  decodeListSkillVersionsResponse,
  decodeListSkillsResponse,
  decodePreviewRevocationResponse,
  decodeSaveSkillResponse,
  decodeToggleSkillResponse,
} from "./skills-codec.ts";

// Client for `SkillsService` in the Runtime. Failures keep their `DaemonRpcError` status and domain code.

const methods = SkillsService.method;

function encodeReference({ path, content, sha256 }: SkillReferenceFile) {
  return { path, content, ...(sha256 !== undefined && { sha256 }) };
}

export async function listSkills(
  rpc: DaemonRpcClient,
  request: ListSkillsRequest = {},
  signal?: AbortSignal,
): Promise<ListSkillsResponse> {
  const reply = await rpc.unary(
    methods.listSkills,
    {
      ...(request.botId !== undefined && { botId: request.botId }),
      ...(request.checkoutRoot !== undefined && { checkoutRoot: request.checkoutRoot }),
    },
    signal && { signal },
  );
  return decodeListSkillsResponse(reply);
}

export async function getSkill(
  rpc: DaemonRpcClient,
  request: GetSkillRequest,
  signal?: AbortSignal,
): Promise<GetSkillResponse> {
  const reply = await rpc.unary(
    methods.getSkill,
    {
      slugOrId: request.slugOrId,
      ...(request.botId !== undefined && { botId: request.botId }),
      ...(request.checkoutRoot !== undefined && { checkoutRoot: request.checkoutRoot }),
    },
    signal && { signal },
  );
  return decodeGetSkillResponse(reply);
}

export async function saveSkill(
  rpc: DaemonRpcClient,
  request: SaveSkillRequest,
  signal?: AbortSignal,
): Promise<SaveSkillResponse> {
  const reply = await rpc.unary(
    methods.saveSkill,
    {
      slug: request.slug,
      name: request.name,
      description: request.description,
      body: request.body,
      references: (request.references ?? []).map(encodeReference),
      ...(request.userAuthoredDescription !== undefined && {
        userAuthoredDescription: request.userAuthoredDescription,
      }),
      ...(request.botId !== undefined && { botId: request.botId }),
    },
    signal && { signal },
  );
  return decodeSaveSkillResponse(reply);
}

export async function deleteSkill(
  rpc: DaemonRpcClient,
  request: DeleteSkillRequest,
  signal?: AbortSignal,
): Promise<DeleteSkillResponse> {
  const reply = await rpc.unary(
    methods.deleteSkill,
    {
      skillId: request.skillId,
    },
    signal && { signal },
  );
  return decodeDeleteSkillResponse(reply);
}

export async function toggleSkill(
  rpc: DaemonRpcClient,
  request: ToggleSkillRequest,
  signal?: AbortSignal,
): Promise<ToggleSkillResponse> {
  const reply = await rpc.unary(
    methods.toggleSkill,
    {
      skillRef: request.skillRef,
      enabled: request.enabled,
      ...(request.botId !== undefined && { botId: request.botId }),
    },
    signal && { signal },
  );
  return decodeToggleSkillResponse(reply);
}

export async function forkOfficialSkill(
  rpc: DaemonRpcClient,
  request: ForkOfficialSkillRequest,
  signal?: AbortSignal,
): Promise<ForkOfficialSkillResponse> {
  const reply = await rpc.unary(
    methods.forkOfficialSkill,
    {
      officialSlug: request.officialSlug,
      ...(request.newSlug !== undefined && { newSlug: request.newSlug }),
      ...(request.name !== undefined && { name: request.name }),
      ...(request.botId !== undefined && { botId: request.botId }),
    },
    signal && { signal },
  );
  return decodeForkOfficialSkillResponse(reply);
}

export async function importSkill(
  rpc: DaemonRpcClient,
  request: ImportSkillRequest,
  signal?: AbortSignal,
): Promise<ImportSkillResponse> {
  const reply = await rpc.unary(
    methods.importSkill,
    {
      ...(request.slug !== undefined && { slug: request.slug }),
      ...(request.name !== undefined && { name: request.name }),
      ...(request.description !== undefined && { description: request.description }),
      ...(request.skillMarkdown !== undefined && { skillMarkdown: request.skillMarkdown }),
      references: (request.references ?? []).map(encodeReference),
      ...(request.directoryPath !== undefined && { directoryPath: request.directoryPath }),
      ...(request.sourceLabel !== undefined && { sourceLabel: request.sourceLabel }),
      ...(request.userAuthoredDescription !== undefined && {
        userAuthoredDescription: request.userAuthoredDescription,
      }),
      ...(request.botId !== undefined && { botId: request.botId }),
    },
    signal && { signal },
  );
  return decodeImportSkillResponse(reply);
}

export async function exportSkill(
  rpc: DaemonRpcClient,
  request: ExportSkillRequest,
  signal?: AbortSignal,
): Promise<ExportSkillResponse> {
  const reply = await rpc.unary(
    methods.exportSkill,
    {
      slugOrId: request.slugOrId,
      ...(request.targetDirectory !== undefined && { targetDirectory: request.targetDirectory }),
    },
    signal && { signal },
  );
  return decodeExportSkillResponse(reply);
}

export async function previewSkillRevocation(
  rpc: DaemonRpcClient,
  request: PreviewRevocationRequest,
  signal?: AbortSignal,
): Promise<PreviewRevocationResponse> {
  const reply = await rpc.unary(
    methods.previewRevocation,
    {
      skillId: request.skillId,
      ...(request.versionId !== undefined && { versionId: request.versionId }),
    },
    signal && { signal },
  );
  return decodePreviewRevocationResponse(reply);
}

export async function executeSkillRevocation(
  rpc: DaemonRpcClient,
  request: ExecuteRevocationRequest,
  signal?: AbortSignal,
): Promise<ExecuteRevocationResponse> {
  const reply = await rpc.unary(
    methods.executeRevocation,
    {
      skillId: request.skillId,
      ...(request.versionId !== undefined && { versionId: request.versionId }),
      ...(request.reason !== undefined && { reason: request.reason }),
    },
    signal && { signal },
  );
  return decodeExecuteRevocationResponse(reply);
}

export async function listSkillVersions(
  rpc: DaemonRpcClient,
  request: ListSkillVersionsRequest,
  signal?: AbortSignal,
): Promise<ListSkillVersionsResponse> {
  const reply = await rpc.unary(
    methods.listSkillVersions,
    {
      skillId: request.skillId,
    },
    signal && { signal },
  );
  return decodeListSkillVersionsResponse(reply);
}

export async function discoverCheckoutSkills(
  rpc: DaemonRpcClient,
  request: DiscoverCheckoutSkillsRequest,
  signal?: AbortSignal,
): Promise<DiscoverCheckoutSkillsResponse> {
  const reply = await rpc.unary(
    methods.discoverCheckoutSkills,
    {
      checkoutRoot: request.checkoutRoot,
    },
    signal && { signal },
  );
  return decodeDiscoverCheckoutSkillsResponse(reply);
}

export async function getSkillCatalog(
  rpc: DaemonRpcClient,
  request: GetSkillCatalogRequest = {},
  signal?: AbortSignal,
): Promise<GetSkillCatalogResponse> {
  const reply = await rpc.unary(
    methods.getSkillCatalog,
    {
      ...(request.botId !== undefined && { botId: request.botId }),
      ...(request.checkoutRoot !== undefined && { checkoutRoot: request.checkoutRoot }),
      ...(request.maxTokens !== undefined && { maxTokens: request.maxTokens }),
    },
    signal && { signal },
  );
  return decodeGetSkillCatalogResponse(reply);
}
