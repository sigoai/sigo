import { ACCOUNT_AUTH_PATH, PERSONAL_ACCESS_TOKEN_PATH } from "@sigo/accounts/contract";

// Routes the renderer may reach through the main-process Account proxy (ADR-0014). The proxy attaches the Account
// bearer, which never leaves the main process, so it forwards only the routes the workbench needs.

const PERSONAL_ACCESS_TOKEN_ROUTES: ReadonlySet<string> = new Set(
  ["list", "create", "revoke"].map(
    (action) => `${ACCOUNT_AUTH_PATH}${PERSONAL_ACCESS_TOKEN_PATH}/${action}`,
  ),
);

/** Whether `path` (pathname plus optional query) may be proxied with the Account bearer. */
export function isAccountProxyPath(path: string): boolean {
  return (
    path.startsWith("/v1/cloud/") ||
    path.startsWith("/v1/environments/") ||
    path.startsWith("/v1/webhooks/routes/") ||
    // Space API (ADR-0044): the collection itself and every `/v1/spaces/...` route.
    path === "/v1/spaces" ||
    path.startsWith("/v1/spaces/") ||
    // Personal access token management (ADR-0048): exactly list, create, and revoke, without a query.
    PERSONAL_ACCESS_TOKEN_ROUTES.has(path)
  );
}
