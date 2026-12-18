import { ACCOUNT_AUTH_PATH, PERSONAL_ACCESS_TOKEN_PATH } from "@sigo/accounts/contract";

// Routes the renderer may reach through the main-process Account proxy (ADR-0014). The proxy attaches the Account
// bearer, which never leaves the main process, so it forwards only the routes the workbench needs.

const PERSONAL_ACCESS_TOKEN_ROUTES: ReadonlySet<string> = new Set(
  ["list", "create", "revoke"].map(
    (action) => `${ACCOUNT_AUTH_PATH}${PERSONAL_ACCESS_TOKEN_PATH}/${action}`,
  ),
);

const PUBLIC_ACCOUNT_PROXY_PATHS: ReadonlySet<string> = new Set([
  // Public Workspace invitation & Invite link previews by secret token (ADR-0052): work before Desktop signs in.
  "/v1/workspaces/invitations/preview",
  "/v1/workspaces/invite-link/preview",
]);

/** Whether `path` may be proxied through the main process even while Desktop is signed out. */
export function isPublicAccountProxyPath(path: string): boolean {
  return PUBLIC_ACCOUNT_PROXY_PATHS.has(path);
}

/** Whether `path` (pathname plus optional query) may be proxied with the Account bearer. */
export function isAccountProxyPath(path: string): boolean {
  return (
    path.startsWith("/v1/cloud/") ||
    path.startsWith("/v1/environments/") ||
    path.startsWith("/v1/webhooks/routes/") ||
    // Workspace API (ADR-0044): the collection itself and every `/v1/workspaces/...` route.
    path === "/v1/workspaces" ||
    path.startsWith("/v1/workspaces/") ||
    // Personal access token management (ADR-0050): exactly list, create, and revoke, without a query.
    PERSONAL_ACCESS_TOKEN_ROUTES.has(path)
  );
}

export function isExplainerPublicLinkProxyPath(path: string, method: string): boolean {
  return (
    (method === "GET" || method === "POST") &&
    /^\/v1\/explainers\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/public-link$/i.test(path)
  );
}

/** Explainer owner controls may carry the Account bearer through the Workbench. */
export function isExplainerProxyPath(
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
): boolean {
  if (method === "GET" && path === "/v1/explainers/availability") return true;
  if (method === "GET" && /^\/v1\/explainers\/search\?q=[^&#]+$/.test(path)) return true;
  if (
    method === "GET" &&
    /^\/v1\/explainers\/mentions\/[a-z0-9%_-]+(?:\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/i.test(
      path,
    )
  )
    return true;
  if (isExplainerSharingProxyPath(path, method)) return true;
  const match = /^\/v1\/explainers\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(.*)$/i.exec(path);
  if (!match) return false;
  const suffix = match[1];
  if (/^\/versions\/[1-9][0-9]*\/source-comparison$/.test(suffix ?? ""))
    return method === "GET" || method === "PUT";
  switch (method) {
    case "GET":
      return (
        suffix === "/history" ||
        /^\/versions\/[1-9][0-9]*(?:\/thumbnail(?:\?width=(?:desktop|phone))?)?$/.test(suffix ?? "")
      );
    case "POST":
      return (
        suffix === "/open" ||
        suffix === "/restore" ||
        /^\/versions\/[1-9][0-9]*\/restore$/.test(suffix ?? "")
      );
    case "DELETE":
      return suffix === "";
    case "PUT":
      return false;
  }
}

export function isExplainerFollowUpProxyPath(method: string, path: string): boolean {
  const collection = /^\/v1\/explainers\/[0-9a-f-]{36}\/follow-ups$/i.test(path);
  if (method === "GET") return collection;
  return (
    method === "POST" &&
    (collection ||
      /^\/v1\/explainers\/[0-9a-f-]{36}\/follow-ups\/[0-9a-f-]{36}\/(retarget|withdraw)$/i.test(
        path,
      ))
  );
}

function isExplainerSharingProxyPath(path: string, method: string): boolean {
  const comments = /^\/v1\/explainers\/shared\/[a-z0-9%_-]+\/[0-9a-f-]{36}\/comments$/i;
  if (comments.test(path)) return method === "GET" || method === "POST";
  const ownerShare = /^\/v1\/explainers\/[0-9a-f-]{36}\/share(?:\?projects=[a-z0-9%_-]+)?$/i;
  const sharedEntry = /^\/v1\/explainers\/shared\/[a-z0-9%_-]+\/[0-9a-f-]{36}$/i;
  if (method === "POST")
    return (ownerShare.test(path) || sharedEntry.test(path)) && !path.includes("?");
  if (method !== "GET") return false;
  const sharedRead =
    /^\/v1\/explainers\/shared(?:\/[a-z0-9%_-]+(?:\/[0-9a-f-]{36}(?:\?(?:version=[1-9][0-9]*(?:&(?:thumbnail=(?:desktop|phone)|sourceComparison=1))?|known=[1-9][0-9]*(?:&copy=1&project=[0-9a-f-]*)?))?)?)?$/i;
  return (
    path === "/v1/explainers/sharing-audiences" || ownerShare.test(path) || sharedRead.test(path)
  );
}
