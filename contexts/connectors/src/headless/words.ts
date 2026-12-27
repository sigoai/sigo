import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";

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

/** The name of a computer at the start of a sentence; it is `this computer` until it is known. */
export function atStart(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Why a token was not saved, with the next step. */
export function tokenProblem(error: unknown, name: string, computerName: string): string {
  const offline = `${atStart(computerName)} could not be reached to save the token. Nothing was changed. Wake it, then try again.`;
  if (!isDaemonRpcError(error)) return offline;
  if (error.domainCode === DOMAIN_CODES.AUTH_FAILED)
    return `${name} did not accept this token. Check that it has not expired, or make a new one.`;
  if (error.domainCode === DOMAIN_CODES.UPSTREAM_ERROR)
    return `${name} did not answer ${computerName}. Nothing was changed. Try again.`;
  return connectorErrorText(error, offline);
}
