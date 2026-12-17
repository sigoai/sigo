import {
  deleteSkill,
  discoverCheckoutSkills,
  executeSkillRevocation,
  exportSkill,
  forkOfficialSkill,
  getSkill,
  getSkillCatalog,
  importSkill,
  listSkillVersions,
  listSkills,
  previewSkillRevocation,
  saveSkill,
  toggleSkill,
} from "../../../contexts/skills/src/client.ts";
import {
  deleteSkillRequestSchema,
  discoverCheckoutSkillsRequestSchema,
  executeRevocationRequestSchema,
  exportSkillRequestSchema,
  forkOfficialSkillRequestSchema,
  getSkillCatalogRequestSchema,
  getSkillRequestSchema,
  importSkillRequestSchema,
  listSkillVersionsRequestSchema,
  listSkillsRequestSchema,
  previewRevocationRequestSchema,
  saveSkillRequestSchema,
  toggleSkillRequestSchema,
} from "../../../contexts/skills/src/contract.ts";
import {
  CHECKOUT_SKILL_READ_ONLY_DOMAIN_CODE,
  INVALID_SKILL_DOMAIN_CODE,
  isDaemonRpcError,
  OFFICIAL_SKILL_READ_ONLY_DOMAIN_CODE,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  SKILL_NOT_FOUND_DOMAIN_CODE,
  SLUG_CONFLICT_DOMAIN_CODE,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { SKILL_API_PATHS } from "./test-paths.ts";
import { registerTypedRoutes, typedRoute } from "./typed-routes.ts";

const CODE_STATUS: Readonly<Record<string, number>> = {
  [SKILL_NOT_FOUND_DOMAIN_CODE]: 404,
  [OFFICIAL_SKILL_READ_ONLY_DOMAIN_CODE]: 409,
  [CHECKOUT_SKILL_READ_ONLY_DOMAIN_CODE]: 409,
  [SLUG_CONFLICT_DOMAIN_CODE]: 409,
  [INVALID_SKILL_DOMAIN_CODE]: 400,
  [RUNTIME_UNAVAILABLE_DOMAIN_CODE]: 503,
};

function skillErrorResponse(error: unknown): Response {
  if (!isDaemonRpcError(error)) throw error;
  const code = error.domainCode || "rpc_error";
  const status = CODE_STATUS[code] ?? (error.status === StatusCode.INVALID_ARGUMENT ? 400 : 500);
  return Response.json({ error: code }, { status });
}

const SKILL_ROUTES = {
  [SKILL_API_PATHS.list]: typedRoute(listSkillsRequestSchema, listSkills),
  [SKILL_API_PATHS.get]: typedRoute(getSkillRequestSchema, getSkill),
  [SKILL_API_PATHS.save]: typedRoute(saveSkillRequestSchema, saveSkill),
  [SKILL_API_PATHS.delete]: typedRoute(deleteSkillRequestSchema, deleteSkill),
  [SKILL_API_PATHS.toggle]: typedRoute(toggleSkillRequestSchema, toggleSkill),
  [SKILL_API_PATHS.forkOfficial]: typedRoute(forkOfficialSkillRequestSchema, forkOfficialSkill),
  [SKILL_API_PATHS.importSkill]: typedRoute(importSkillRequestSchema, importSkill),
  [SKILL_API_PATHS.exportSkill]: typedRoute(exportSkillRequestSchema, exportSkill),
  [SKILL_API_PATHS.previewRevocation]: typedRoute(
    previewRevocationRequestSchema,
    previewSkillRevocation,
  ),
  [SKILL_API_PATHS.executeRevocation]: typedRoute(
    executeRevocationRequestSchema,
    executeSkillRevocation,
  ),
  [SKILL_API_PATHS.listVersions]: typedRoute(listSkillVersionsRequestSchema, listSkillVersions),
  [SKILL_API_PATHS.discoverCheckout]: typedRoute(
    discoverCheckoutSkillsRequestSchema,
    discoverCheckoutSkills,
  ),
  [SKILL_API_PATHS.catalog]: typedRoute(getSkillCatalogRequestSchema, getSkillCatalog),
};

/** Register the Skills calls for the Local owner (see `docs/agents/proto-test-helpers.md`). */
export function registerProtoSkillRoutes(registry: ProtoBackendRegistry): void {
  registerTypedRoutes(registry, SKILL_ROUTES, skillErrorResponse);
}
