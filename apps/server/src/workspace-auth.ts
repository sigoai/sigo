import {
  DESKTOP_WORKBENCH_ORIGIN,
  isAllowedWebOrigin,
  MOBILE_APP_ORIGIN,
} from "@sigo/accounts/contract";
import type { AccountService } from "@sigo/accounts/server";

// Shared authentication, Origin allowlist, and WebSocket subprotocol token helpers for
// `WorkspaceStore` sync, `CollabRoom`, attachments, and Task resolution routes in `sigo-server`.

const B64U_TOKEN_PREFIX = "b64u.";

/** Checks whether a WebSocket `Origin` header is permitted for Workspace sync and collaboration routes. */
export function isAllowedWorkspaceOrigin(
  webOrigin: string | undefined,
  origin: string | null,
): boolean {
  if (origin === null) return true;
  return (
    isAllowedWebOrigin(webOrigin, origin) ||
    origin === MOBILE_APP_ORIGIN ||
    origin === DESKTOP_WORKBENCH_ORIGIN
  );
}

/** Extracts a `Bearer <token>` credential from an HTTP `Authorization` header. */
export function readBearerToken(request: Request): string | undefined {
  const header = request.headers.get("Authorization");
  if (!header) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1];
}

/** Decodes an optionally `b64u.`-encoded credential carried in `Sec-WebSocket-Protocol`. */
export function decodeWebSocketSubprotocolToken(raw: string): string | undefined {
  if (!raw.startsWith(B64U_TOKEN_PREFIX)) return raw;
  const encoded = raw.slice(B64U_TOKEN_PREFIX.length);
  if (encoded.length === 0 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return undefined;
  try {
    const padded =
      encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Reads an Account credential from `Authorization: Bearer` or `Sec-WebSocket-Protocol: <protocol>, <token>`. */
export function readWebSocketCredential(
  request: Request,
  expectedProtocol: string,
): string | undefined {
  const fromHeader = readBearerToken(request);
  if (fromHeader) return fromHeader;
  const raw = request.headers.get("Sec-WebSocket-Protocol");
  if (!raw) return undefined;
  const protocols = raw.split(",").map((entry) => entry.trim());
  if (protocols.length === 2 && protocols[0] === expectedProtocol && protocols[1]) {
    return decodeWebSocketSubprotocolToken(protocols[1]);
  }
  return undefined;
}

/** Authenticates a Bearer session token or Desktop Account JWT against `AccountService`. */
export async function authenticateWorkspaceToken(
  accounts: AccountService,
  token: string,
): Promise<string | undefined> {
  const sessionAccount = await accounts.authenticate({
    headers: new Headers({ Authorization: `Bearer ${token}` }),
  });
  if (sessionAccount) return sessionAccount;
  return accounts.verifyAccountToken(token);
}
