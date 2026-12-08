import {
  deleteSkillResponseSchema,
  discoverWorkspaceSkillsResponseSchema,
  executeRevocationResponseSchema,
  exportSkillResponseSchema,
  forkOfficialSkillResponseSchema,
  getSkillCatalogResponseSchema,
  getSkillResponseSchema,
  importSkillResponseSchema,
  listSkillsResponseSchema,
  listSkillVersionsResponseSchema,
  previewRevocationResponseSchema,
  saveSkillResponseSchema,
  SKILL_API_PATHS,
  toggleSkillResponseSchema,
  type DeleteSkillRequest,
  type DeleteSkillResponse,
  type DiscoverWorkspaceSkillsRequest,
  type DiscoverWorkspaceSkillsResponse,
  type ExecuteRevocationRequest,
  type ExecuteRevocationResponse,
  type ExportSkillRequest,
  type ExportSkillResponse,
  type ForkOfficialSkillRequest,
  type ForkOfficialSkillResponse,
  type GetSkillCatalogRequest,
  type GetSkillCatalogResponse,
  type GetSkillRequest,
  type GetSkillResponse,
  type ImportSkillRequest,
  type ImportSkillResponse,
  type ListSkillsRequest,
  type ListSkillsResponse,
  type ListSkillVersionsRequest,
  type ListSkillVersionsResponse,
  type PreviewRevocationRequest,
  type PreviewRevocationResponse,
  type SaveSkillRequest,
  type SaveSkillResponse,
  type ToggleSkillRequest,
  type ToggleSkillResponse,
} from "./contract.ts";

export * from "./contract.ts";

/** Transport port implemented by Web, Desktop, and Mobile clients for `@sigo/skills` HTTP endpoints. */
export interface SkillApiTransport {
  postJson(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}

export async function listSkills(
  transport: SkillApiTransport,
  request: ListSkillsRequest = {},
  signal?: AbortSignal,
): Promise<ListSkillsResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.list, { ...request }, signal);
  return listSkillsResponseSchema.parse(raw);
}

export async function getSkill(
  transport: SkillApiTransport,
  request: GetSkillRequest,
  signal?: AbortSignal,
): Promise<GetSkillResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.get, { ...request }, signal);
  return getSkillResponseSchema.parse(raw);
}

export async function saveSkill(
  transport: SkillApiTransport,
  request: SaveSkillRequest,
  signal?: AbortSignal,
): Promise<SaveSkillResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.save, { ...request }, signal);
  return saveSkillResponseSchema.parse(raw);
}

export async function deleteSkill(
  transport: SkillApiTransport,
  request: DeleteSkillRequest,
  signal?: AbortSignal,
): Promise<DeleteSkillResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.delete, { ...request }, signal);
  return deleteSkillResponseSchema.parse(raw);
}

export async function toggleSkill(
  transport: SkillApiTransport,
  request: ToggleSkillRequest,
  signal?: AbortSignal,
): Promise<ToggleSkillResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.toggle, { ...request }, signal);
  return toggleSkillResponseSchema.parse(raw);
}

export async function forkOfficialSkill(
  transport: SkillApiTransport,
  request: ForkOfficialSkillRequest,
  signal?: AbortSignal,
): Promise<ForkOfficialSkillResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.forkOfficial, { ...request }, signal);
  return forkOfficialSkillResponseSchema.parse(raw);
}

export async function importSkill(
  transport: SkillApiTransport,
  request: ImportSkillRequest,
  signal?: AbortSignal,
): Promise<ImportSkillResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.importSkill, { ...request }, signal);
  return importSkillResponseSchema.parse(raw);
}

export async function exportSkill(
  transport: SkillApiTransport,
  request: ExportSkillRequest,
  signal?: AbortSignal,
): Promise<ExportSkillResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.exportSkill, { ...request }, signal);
  return exportSkillResponseSchema.parse(raw);
}

export async function previewSkillRevocation(
  transport: SkillApiTransport,
  request: PreviewRevocationRequest,
  signal?: AbortSignal,
): Promise<PreviewRevocationResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.previewRevocation, { ...request }, signal);
  return previewRevocationResponseSchema.parse(raw);
}

export async function executeSkillRevocation(
  transport: SkillApiTransport,
  request: ExecuteRevocationRequest,
  signal?: AbortSignal,
): Promise<ExecuteRevocationResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.executeRevocation, { ...request }, signal);
  return executeRevocationResponseSchema.parse(raw);
}

export async function listSkillVersions(
  transport: SkillApiTransport,
  request: ListSkillVersionsRequest,
  signal?: AbortSignal,
): Promise<ListSkillVersionsResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.listVersions, { ...request }, signal);
  return listSkillVersionsResponseSchema.parse(raw);
}

export async function discoverWorkspaceSkills(
  transport: SkillApiTransport,
  request: DiscoverWorkspaceSkillsRequest,
  signal?: AbortSignal,
): Promise<DiscoverWorkspaceSkillsResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.discoverWorkspace, { ...request }, signal);
  return discoverWorkspaceSkillsResponseSchema.parse(raw);
}

export async function getSkillCatalog(
  transport: SkillApiTransport,
  request: GetSkillCatalogRequest = {},
  signal?: AbortSignal,
): Promise<GetSkillCatalogResponse> {
  const raw = await transport.postJson(SKILL_API_PATHS.catalog, { ...request }, signal);
  return getSkillCatalogResponseSchema.parse(raw);
}
