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

/** Explainer reads may carry the Account bearer. Publishing is available through the external API. */
export function isExplainerProxyPath(path: string): boolean {
  return (
    path === "/v1/explainers/availability" ||
    /^\/v1\/explainers\/[0-9a-f-]{36}\/versions\/[1-9][0-9]*$/i.test(path)
  );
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
