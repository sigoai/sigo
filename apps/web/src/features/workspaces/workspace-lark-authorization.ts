import { workspaceIdSchema } from "@sigo/workspaces/contract";

import { readAccountBearerToken } from "../account/account-api.ts";
import { launchLark } from "../account/lark-login.ts";

export function startCompanyLark(service: URL, id: string, path: string, link = false) {
  const workspaceId = workspaceIdSchema.parse(id);
  const bearer = readAccountBearerToken(service);
  if (!bearer) throw new Error("session_required");
  return launchLark(service, { workspaceId, ...(link && { link: true }) }, path, bearer);
}
