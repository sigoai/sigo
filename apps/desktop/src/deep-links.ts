import { DESKTOP_PROTOCOL } from "@sigo/accounts/contract";
import { readRelayOrigin } from "@sigo/relay/contract";

// Deep links for Workspace invitations (ADR-0052, SIGO-583) and Workspace/Document resources (ADR-0069):
// - `sh.sigo.desktop:/join/<token>` (or `sh.sigo.desktop://join/<token>`) opens `/join/<token>` in Desktop.
// - `sh.sigo.desktop:/?workspaces=<id>&document=<slug>-<shortId>` (or `sh.sigo.desktop://open?...`)
//   opens the exact Workspace / Document / Task / Project directly inside the Desktop workbench window.

const JOIN_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const WORKSPACE_PARAM_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const ALLOWED_TABS = new Set(["projects", "documents"]);

export interface WorkspaceJoinDeepLink {
  readonly token: string;
  readonly service?: string;
}

export interface WorkspaceResourceDeepLink {
  readonly workspaces: string;
  readonly document?: string;
  readonly task?: string;
  readonly project?: string;
  readonly tab?: "projects" | "documents";
  readonly service?: string;
}

/**
 * Parses a Desktop Workspace join deep link (`sh.sigo.desktop:/join/<token>[?service=<origin>]`),
 * returning undefined for unrelated or malformed URLs.
 */
export function parseWorkspaceJoinDeepLink(raw: string): WorkspaceJoinDeepLink | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== `${DESKTOP_PROTOCOL}:`) return undefined;

  let rawToken: string | undefined;
  if (parsed.host === "join") {
    const match = /^\/([^/]+)\/?$/.exec(parsed.pathname);
    rawToken = match?.[1];
  } else if (parsed.host === "") {
    const match = /^\/join\/([^/]+)\/?$/.exec(parsed.pathname);
    rawToken = match?.[1];
  }
  if (!rawToken) return undefined;

  let token: string;
  try {
    token = decodeURIComponent(rawToken);
  } catch {
    return undefined;
  }
  if (!JOIN_TOKEN_PATTERN.test(token)) return undefined;

  const serviceParam = parsed.searchParams.get("service");
  const service = serviceParam ? readRelayOrigin(serviceParam)?.origin : undefined;
  return { token, ...(service && { service }) };
}

function readSafeParam(params: URLSearchParams, key: string): string | undefined {
  const value = params.get(key)?.trim();
  if (!value || !WORKSPACE_PARAM_PATTERN.test(value)) return undefined;
  return value;
}

/**
 * Parses a Desktop Workspace / Document deep link (`sh.sigo.desktop:/?workspaces=<id>&document=<ref>`
 * or `sh.sigo.desktop://open?workspaces=<id>&document=<ref>`), returning undefined for unrelated URLs.
 */
export function parseWorkspaceResourceDeepLink(raw: string): WorkspaceResourceDeepLink | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== `${DESKTOP_PROTOCOL}:`) return undefined;

  const validLocation =
    (parsed.host === "" &&
      (parsed.pathname === "/" || parsed.pathname === "/open" || parsed.pathname === "")) ||
    (parsed.host === "open" && (parsed.pathname === "/" || parsed.pathname === ""));
  if (!validLocation) return undefined;

  const workspaces = readSafeParam(parsed.searchParams, "workspaces");
  if (!workspaces) return undefined;

  const document = readSafeParam(parsed.searchParams, "document");
  const task = readSafeParam(parsed.searchParams, "task");
  const project = readSafeParam(parsed.searchParams, "project");
  const rawTab = parsed.searchParams.get("tab")?.trim();
  const tab = rawTab && ALLOWED_TABS.has(rawTab) ? (rawTab as "projects" | "documents") : undefined;
  const serviceParam = parsed.searchParams.get("service");
  const service = serviceParam ? readRelayOrigin(serviceParam)?.origin : undefined;

  return {
    workspaces,
    ...(document && { document }),
    ...(task && { task }),
    ...(project && { project }),
    ...(tab && { tab }),
    ...(service && { service }),
  };
}

/** Builds the `sigo-local://workbench/join/<token>` URL for the Desktop window to load. */
export function workspaceJoinWorkbenchUrl(
  workbenchOrigin: string,
  link: WorkspaceJoinDeepLink,
): string {
  const url = new URL(`/join/${encodeURIComponent(link.token)}`, workbenchOrigin);
  if (link.service) url.searchParams.set("service", link.service);
  return url.href;
}

/** Builds the `sigo-local://workbench/?workspaces=...&document=...` URL for the Desktop window to load. */
export function workspaceResourceWorkbenchUrl(
  workbenchOrigin: string,
  link: WorkspaceResourceDeepLink,
): string {
  const url = new URL("/", workbenchOrigin);
  url.searchParams.set("workspaces", link.workspaces);
  if (link.document) url.searchParams.set("document", link.document);
  else if (link.task) url.searchParams.set("task", link.task);
  else if (link.project) url.searchParams.set("project", link.project);
  else if (link.tab) url.searchParams.set("tab", link.tab);
  if (link.service) url.searchParams.set("service", link.service);
  return url.href;
}

/** Routes a Desktop deep link to the join flow, a Workspace resource, or the Account sign-in handler. */
export function routeDesktopDeepLink(
  raw: string,
  workbenchOrigin: string,
  handlers: {
    openJoin(url: string): void;
    openResource?(url: string): void;
    handleAccount(url: string): void;
  },
): void {
  const join = parseWorkspaceJoinDeepLink(raw);
  if (join) {
    handlers.openJoin(workspaceJoinWorkbenchUrl(workbenchOrigin, join));
    return;
  }
  const resource = parseWorkspaceResourceDeepLink(raw);
  if (resource) {
    const targetUrl = workspaceResourceWorkbenchUrl(workbenchOrigin, resource);
    if (handlers.openResource) handlers.openResource(targetUrl);
    else handlers.openJoin(targetUrl);
    return;
  }
  handlers.handleAccount(raw);
}
