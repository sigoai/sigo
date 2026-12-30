import { createORPCClient, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import {
  parseSyncStreamEvent,
  SyncUpgradeRequiredError,
  type SyncEvent,
  type SyncTransport,
} from "@sigo/sync-client";
import { z } from "zod";

import { workspaceRecoveryPath, workspaceRecoveryStatusSchema } from "../contract/recovery.ts";
import {
  WORKSPACE_SYNC_MISMATCH_CLOSE_CODE,
  WORKSPACE_SYNC_PROTOCOL,
  workspaceSyncEventSchema,
  workspaceSyncPath,
  type WorkspaceSyncContract,
} from "../sync-contract.ts";
import {
  pinWorkspaceClient,
  createWorkspaceHttpClient,
  parseUpgradeRequired,
} from "./workspace-http-client.ts";
import type {
  OpenWorkspaceSyncSessionOptions,
  WorkspaceSyncWebSocket,
} from "./workspace-sync-client-types.ts";

// WebSocket transport for the Workspace sync stream: URL and subprotocol encoding plus the default
// browser connection.

const closeEventSchema = z.object({
  code: z.number().optional(),
  reason: z.string().optional(),
});

export function defaultConnectWebSocket(
  url: string,
  protocols: readonly string[],
  signal?: AbortSignal,
): Promise<WorkspaceSyncWebSocket> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const socket = new WebSocket(url, [...protocols]);
    const cleanup = () => {
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const onOpen = () => {
      cleanup();
      resolve(socket);
    };
    const onError = () => {
      cleanup();
      reject(new Error(`Failed to open Workspace sync WebSocket: ${url}`));
    };
    const onAbort = () => {
      cleanup();
      reject(signal?.reason);
      socket.close();
    };
    socket.addEventListener("open", onOpen, { once: true });
    socket.addEventListener("error", onError, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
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

export function isRevokedCloseEvent(rawEvent: unknown): boolean {
  const parsed = closeEventSchema.safeParse(rawEvent);
  if (!parsed.success) return false;
  const code = parsed.data.code ?? 1000;
  const reason = parsed.data.reason ?? "";
  return (
    REVOKED_CLOSE_CODES.has(code) ||
    reason === "member_paused" ||
    reason === "member_removed" ||
    reason === "workspace_deleted" ||
    reason === "workspace_purged"
  );
}

export function parseCloseReason(rawEvent: unknown): string {
  const parsed = closeEventSchema.safeParse(rawEvent);
  return parsed.success ? (parsed.data.reason ?? "") : "";
}

export function createWorkspaceSyncTransport(
  options: OpenWorkspaceSyncSessionOptions,
): SyncTransport {
  const recovery: NonNullable<SyncTransport["recovery"]> = {
    generation: 1,
    changed: options.onRecoveryGenerationChanged,
    async authorize() {
      const request = new Request(
        new URL(workspaceRecoveryPath(options.workspaceId), options.serviceOrigin),
        {
          headers: { Authorization: `Bearer ${await options.getToken()}` },
          cache: "no-store",
          redirect: "error",
        },
      );
      const response = await (options.fetch ?? globalThis.fetch)(request);
      if (response.status === 404) {
        const denied = z
          .object({ error: z.literal("member_paused") })
          .safeParse(await response.json().catch(() => null));
        return denied.success ? "member_paused" : "revoked";
      }
      if (!response.ok) throw new Error("Could not confirm Workspace access. Reconnect to retry.");
      const status = workspaceRecoveryStatusSchema.parse(await response.json());
      options.onRecoveryStatus?.(status);
      if (status.phase !== "open") throw new Error("Workspace is recovering. Retry later.");
      return status.recoveryGeneration;
    },
  };
  const createHttpClient = () =>
    createWorkspaceHttpClient({ ...options, recoveryGeneration: recovery.generation });
  return {
    recovery,
    createHttpClient,
    async connect(signal) {
      const { serviceOrigin, workspaceId, getToken, connectWebSocket } = options;
      const generation = recovery.generation;
      const token = await getToken();
      signal.throwIfAborted();
      const url = toWebSocketUrl(
        serviceOrigin,
        workspaceSyncPath(workspaceId) + "?recoveryGeneration=" + String(generation),
      );
      const protocols = [WORKSPACE_SYNC_PROTOCOL, encodeWebSocketSubprotocolToken(token)];
      const socket = connectWebSocket
        ? await connectWebSocket(url, protocols, { Authorization: `Bearer ${token}` })
        : await defaultConnectWebSocket(url, protocols, signal);
      const client: ContractRouterClient<WorkspaceSyncContract> = createORPCClient(
        new RPCLink({ websocket: hideRefusalFromRpc(socket) }),
      );
      return { socket, client: pinWorkspaceClient(client, generation) };
    },
    decodeEvent(raw) {
      const event = decodeWorkspaceEvent(raw, recovery.generation);
      if (event?.type === "metadata_updated" || event?.type === "caught_up") {
        options.onRosterUpdated?.();
      }
      return event;
    },
    readUpgradeRequired: readWorkspaceUpgradeRequired,
    readRevokedCloseReason(event) {
      return isRevokedCloseEvent(event) ? parseCloseReason(event) || "access_revoked" : undefined;
    },
    async probeRevocation(sinceSeq) {
      if (!options.fetch && typeof globalThis.fetch === "undefined") return undefined;
      try {
        await createHttpClient().pull({ sinceSeq, withoutDeferred: true });
      } catch (error) {
        if (error instanceof ORPCError && error.code === "MEMBER_PAUSED") return "member_paused";
        if (error instanceof ORPCError && error.code === "NOT_FOUND") return "member_removed";
        if (error instanceof SyncUpgradeRequiredError) throw error;
      }
      return undefined;
    },
  };
}

const messageEventSchema = z.object({ data: z.string() });

/** Recognizes the raw `upgrade_required` frame, or the close code alone when that frame was lost. */
export function readWorkspaceUpgradeRequired(
  rawEvent: unknown,
): SyncUpgradeRequiredError | undefined {
  const message = messageEventSchema.safeParse(rawEvent);
  if (message.success) return parseUpgradeRequired(message.data.data);
  const close = closeEventSchema.safeParse(rawEvent);
  return close.success && close.data.code === WORKSPACE_SYNC_MISMATCH_CLOSE_CODE
    ? new SyncUpgradeRequiredError()
    : undefined;
}

/** The refusal is not an RPC frame, and the RPC client would fail while decoding it. */
function hideRefusalFromRpc(socket: WorkspaceSyncWebSocket): WorkspaceSyncWebSocket {
  const addEventListener = (type: string, listener: unknown, options?: unknown): void => {
    const forward = (event: unknown) => {
      if (readWorkspaceUpgradeRequired(event)) return;
      if (typeof listener === "function") Reflect.apply(listener, socket, [event]);
    };
    const target = type === "message" ? forward : listener;
    Reflect.apply(socket.addEventListener, socket, [type, target, options]);
  };
  return new Proxy(socket, {
    get(target, key) {
      if (key === "addEventListener") return addEventListener;
      const value: unknown = Reflect.get(target, key, target);
      // Native sockets reject method calls whose receiver is the proxy.
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const WORKSPACE_EVENT_TYPES: ReadonlySet<string> = new Set(
  workspaceSyncEventSchema.options.map((event) => event.shape.type.value),
);

function decodeWorkspaceEvent(raw: unknown, generation: number): SyncEvent | undefined {
  const event = parseSyncStreamEvent(workspaceSyncEventSchema, WORKSPACE_EVENT_TYPES, raw);
  if (!event) return undefined;
  if (event.type !== "upgrade_required" && event.recoveryGeneration !== generation)
    return undefined;
  switch (event.type) {
    case "snapshot_start":
    case "caught_up": {
      const { workspaceKey, ...rest } = event;
      return { ...rest, scopeKey: workspaceKey };
    }
    case "roster_updated":
      return { type: "metadata_updated", scopeKey: event.workspaceKey, role: event.role };
    case "upgrade_required":
      throw new SyncUpgradeRequiredError(event.requiredVersion);
    default:
      return event;
  }
}
