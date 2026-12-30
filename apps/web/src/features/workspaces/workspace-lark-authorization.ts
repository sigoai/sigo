import { workspaceIdSchema } from "@sigo/workspaces/contract";

import { readAccountBearerToken } from "../account/account-api.ts";
import { launchLark } from "../account/lark-login.ts";
import { openBeside } from "../account/page-location.ts";

export function openWorkspaceInBrowser(service: URL | string, id: string, settings?: "lark") {
  const url = new URL("/v1/lark/verify", service);
  url.searchParams.set("workspaceId", id);
  if (settings) url.searchParams.set("workspaceSettings", settings);
  openBeside(url.href);
}

export function startCompanyLark(service: URL, id: string, path: string, link = false) {
  const workspaceId = workspaceIdSchema.parse(id);
  const bearer = readAccountBearerToken(service);
  if (!bearer) throw new Error("session_required");
  return launchLark(service, { workspaceId, ...(link && { link: true }) }, path, bearer);
}
