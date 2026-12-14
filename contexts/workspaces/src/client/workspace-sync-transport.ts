import { z } from "zod";

import type { WorkspaceSyncEvent } from "../sync-contract.ts";
import type { WorkspaceSyncWebSocket } from "./workspace-sync-client-types.ts";

// WebSocket transport for the Workspace sync stream: URL and subprotocol encoding plus the default
// browser connection.

const closeEventSchema = z.object({
  code: z.number().optional(),
  reason: z.string().optional(),
});

export function defaultConnectWebSocket(
  url: string,
  protocols: readonly string[],
): Promise<WorkspaceSyncWebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, [...protocols]);
    const onOpen = () => {
      socket.removeEventListener("error", onError);
      resolve(socket);
    };
    const onError = () => {
      socket.removeEventListener("open", onOpen);
      reject(new Error(`Failed to open Workspace sync WebSocket: ${url}`));
    };
    socket.addEventListener("open", onOpen, { once: true });
    socket.addEventListener("error", onError, { once: true });
  });
}

const SAFE_WS_SUBPROTOCOL_TOKEN = /^[A-Za-z0-9._-]+$/;
const B64U_TOKEN_PREFIX = "b64u.";

export function encodeWebSocketSubprotocolToken(token: string): string {
  if (SAFE_WS_SUBPROTOCOL_TOKEN.test(token) && !token.startsWith(B64U_TOKEN_PREFIX)) {
    return token;
  }
  const bytes = new TextEncoder().encode(token);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64url = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `${B64U_TOKEN_PREFIX}${base64url}`;
}

export function toWebSocketUrl(serviceOrigin: string, path: string): string {
  const url = new URL(path, serviceOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

const REVOKED_CLOSE_CODES = new Set([4403, 4404]);
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 15_000;

/**
 * Opens a local-first Workspace sync session backed by TanStack DB, IndexedDB persistence,
 * a `@tanstack/offline-transactions` outbox, and multi-tab leader coordination.
 */

export function isRevokedCloseEvent(rawEvent: unknown): boolean {
  const parsed = closeEventSchema.safeParse(rawEvent);
  if (!parsed.success) return false;
  const code = parsed.data.code ?? 1000;
  const reason = parsed.data.reason ?? "";
  return (
    REVOKED_CLOSE_CODES.has(code) ||
    reason === "member_removed" ||
    reason === "workspace_deleted" ||
    reason === "workspace_purged"
  );
}

export function parseCloseReason(rawEvent: unknown): string {
  const parsed = closeEventSchema.safeParse(rawEvent);
  return parsed.success ? (parsed.data.reason ?? "") : "";
}

/** True when the browser reports no network connectivity. */
export function isBrowserOffline(): boolean {
  const nav = (globalThis as { readonly navigator?: { readonly onLine?: unknown } }).navigator;
  return nav?.onLine === false;
}

export type { WorkspaceSyncEvent };
export { DEFAULT_RECONNECT_BASE_MS, DEFAULT_RECONNECT_MAX_MS };
