import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";

import {
  CONNECTION_GRANT_LEVELS,
  type ConnectionGrantLevel,
  type ConnectionKind,
} from "../contract.ts";

export * from "../contract.ts";

/** The levels a Bot can have on a connection. Every tool of an added server asks each time. */
export function grantLevelsOf(kind: ConnectionKind): readonly ConnectionGrantLevel[] {
  return kind === "owner_added" ? ["off", "write"] : CONNECTION_GRANT_LEVELS;
}

/** What a Bot may do with a connection, as the owner reads it (decision 0209). */
export function formatGrantLevelLabel(level: ConnectionGrantLevel): string {
  switch (level) {
    case "off":
      return "Off";
    case "read":
      return "Read only";
    case "write":
      return "Read and write";
  }
}

/** Shown when the Connectors of a computer cannot be read. */
export const CONNECTORS_UNREADABLE =
  "Could not load Connectors. Check the connection to the computer.";

/** The Host daemon's message for a failure that it explains to the owner, or else `fallback`. */
export function connectorErrorText(error: unknown, fallback: string): string {
  const explained =
    isDaemonRpcError(error) &&
    (error.domainCode === DOMAIN_CODES.ACCOUNT_MISMATCH ||
      error.domainCode === DOMAIN_CODES.SIGN_IN_FAILED ||
      error.domainCode === DOMAIN_CODES.INVALID_OAUTH_STATE ||
      error.domainCode === DOMAIN_CODES.UNSUPPORTED);
  return explained ? error.rpcMessage : fallback;
}

const ADD_SERVER_CODES: ReadonlySet<string> = new Set([
  DOMAIN_CODES.INVALID_REQUEST,
  DOMAIN_CODES.UNSUPPORTED,
  DOMAIN_CODES.SERVER_UNREACHABLE,
  DOMAIN_CODES.NOT_MCP_SERVER,
  DOMAIN_CODES.TOKEN_REQUIRED,
  DOMAIN_CODES.SIGN_IN_REQUIRED,
  DOMAIN_CODES.AUTH_FAILED,
  DOMAIN_CODES.SIGN_IN_FAILED,
  DOMAIN_CODES.LIMIT_EXCEEDED,
]);

/** Why a server was not added, with the next step. */
export function addServerErrorText(error: unknown): string {
  return isDaemonRpcError(error) && ADD_SERVER_CODES.has(error.domainCode)
    ? error.rpcMessage
    : "Could not reach the computer. Check that it is on, then try again.";
}

export * from "./catalog-list.ts";
export * from "./connection-list.ts";
export * from "./device-sign-in.ts";
export * from "./disconnect.ts";
export * from "./queries.ts";
