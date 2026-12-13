/** Mount path for better-auth; OAuth callbacks live at `${ACCOUNT_AUTH_PATH}/callback/<provider>`. */
export const ACCOUNT_AUTH_PATH = "/api/auth";

export * from "./contract/account-management.ts";
export * from "./contract/desktop-sign-in.ts";
export * from "./contract/personal-access-token-api.ts";
export * from "./contract/service-metadata.ts";
export * from "./contract/sign-in.ts";
// ---- Personal access tokens (ADR-0050): format helpers plus the management API wire shapes. ----
export * from "./personal-access-token.ts";

export { officialWebOriginForService } from "./official-web-origin.ts";
