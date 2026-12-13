import { RELAY_PROTOCOL } from "@sigo/relay/contract";
import type { DurableObjectSqliteStorage } from "@sigo/sqlite-store";
import { z } from "zod";

// Hibernation-safe Relay connection state: the attachment schema, generation matching, nonces, and the
// WebSocket upgrade helper shared by the admission path.

/** Generation authorized by the public router. The router overwrites external values for browser and Host daemon. */
export const ENVIRONMENT_LINK_HEADER = "X-Sigo-Environment-Link";

/** Connections that do not answer the challenge within this deadline are closed. */
export const PROOF_TIMEOUT_MS = 10_000;
export const STANDBY_TIMEOUT_MS = 30_000;
export const LAST_SEEN_KEY = "lastSeenAt";

const hostDaemonConnection = z.object({
  environmentId: z.string().optional(),
  linkGeneration: z.string().optional(),
  generation: z.string(),
  latencyMs: z.number(),
});

// WebSocket attachments persist across hibernation; narrow them with the schema on wakeup instead of asserting.
const connectionSchema = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("pending"),
    linkGeneration: z.string().optional(),
    environmentId: z.string(),
    publicKey: z.string(),
    nonce: z.string(),
    challengedAt: z.number(),
    standby: z.literal(true).optional(),
  }),
  hostDaemonConnection.extend({
    // Keep the legacy role so hibernating sockets can wake after a Relay deployment.
    role: z.literal("companion"),
    previousGeneration: z.string().optional(),
  }),
  hostDaemonConnection.extend({ role: z.literal("draining") }),
  z.object({
    role: z.literal("standby"),
    environmentId: z.string(),
    publicKey: z.string(),
    linkGeneration: z.string(),
    previousGeneration: z.string().nullable(),
    latencyMs: z.number(),
    expiresAt: z.number(),
  }),
  z.object({
    role: z.enum(["browser", "tunnel"]),
    linkGeneration: z.string().optional(),
    generation: z.string(),
    tunnelId: z.string(),
  }),
]);
export type Connection = z.infer<typeof connectionSchema>;
export type PendingConnection = Extract<Connection, { role: "pending" }>;
export type StandbyConnection = Extract<Connection, { role: "standby" }>;
export type CompanionConnection = Extract<Connection, { role: "companion" }>;
export type DrainingConnection = Extract<Connection, { role: "draining" }>;

export function connectionOf(socket: WebSocket): Connection {
  return connectionSchema.parse(socket.deserializeAttachment());
}

export function matchesLinkGeneration(
  socketGeneration: string | undefined,
  current: string,
): boolean {
  return (
    socketGeneration === current ||
    (socketGeneration === undefined && current.startsWith("legacy-"))
  );
}

export function randomNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function adaptStorage(storage: DurableObjectStorage): DurableObjectSqliteStorage {
  return {
    sql: {
      exec(query, ...bindings) {
        return storage.sql.exec(query, ...bindings);
      },
    },
    transactionSync<T>(closure: () => T): T {
      return storage.transactionSync(closure);
    },
  };
}

export interface UpgradeResult {
  readonly server: WebSocket;
  readonly response: Response;
}

export function upgradeConnection(
  ctx: DurableObjectState,
  connection: Connection,
  tags: string[] = [],
): UpgradeResult {
  const [client, server] = Object.values(new WebSocketPair());
  if (!client || !server) throw new Error("WebSocket pair unavailable.");
  ctx.acceptWebSocket(server, tags);
  server.serializeAttachment(connection);
  return {
    server,
    response: new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": RELAY_PROTOCOL },
    }),
  };
}
