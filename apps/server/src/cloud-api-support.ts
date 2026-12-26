import {
  MAX_PRESENCE_SNAPSHOT_BYTES,
  MAX_READ_SNAPSHOT_BYTES,
  SNAPSHOT_READ_TOKEN_HEADER,
} from "@sigo/cloud-environments/contract";
import { getBotPresenceSnapshot, mayReadSnapshots } from "@sigo/cloud-environments/server";
import { environmentLinks } from "@sigo/relay/schema";
import {
  findEnvironmentLink,
  findEnvironmentLinkState,
  verifyEnvironmentRequest,
} from "@sigo/relay/server";
import { and, eq, sql, type SQL } from "drizzle-orm";

import type { CloudEnvironmentDO } from "./cloud-environment.ts";
import type { Database } from "./database.ts";
import type { RelayControlPort } from "./relay-control.ts";

// Shared plumbing for the Cloud and zero-wake Bot snapshot API handlers: bounded body reads, CORS, signed
// Environment verification, and the active-link predicates that fence stale uploads.

export const MAX_CONTROL_BODY = 16_384;
export const MAX_PRESENCE_BODY = Math.ceil((MAX_PRESENCE_SNAPSHOT_BYTES * 4) / 3) + 2048;
export const MAX_READ_SNAPSHOT_BODY = Math.ceil((MAX_READ_SNAPSHOT_BYTES * 4) / 3) + 4096;

export interface CloudApiDeps {
  db: Database;
  cloudEnvironments: DurableObjectNamespace<CloudEnvironmentDO>;
  relay: RelayControlPort;
  storage: R2Bucket;
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return Response.json(body, {
    status,
    headers: { ...headers, "Cache-Control": "no-store" },
  });
}

export async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<string | undefined> {
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) return;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export async function verifySignedEnvironment(
  request: Request,
  environmentId: string,
  db: Database,
  body: string,
): Promise<{ accountId: string; publicKey: string; generation: string } | undefined> {
  const link = await findEnvironmentLinkState(db, environmentId);
  if (!link || link.unlinking) return;
  const verified = await verifyEnvironmentRequest({
    publicKey: link.publicKey,
    method: request.method,
    path: new URL(request.url).pathname,
    authorization: request.headers.get("Authorization"),
    body,
  });
  return verified ? link : undefined;
}

export function activeLinkPredicate(
  db: Database,
  environmentId: string,
  link: { accountId: string; generation: string },
): SQL<boolean> {
  return sql<boolean>`exists ${db
    .select({ id: environmentLinks.environmentId })
    .from(environmentLinks)
    .where(
      and(
        eq(environmentLinks.environmentId, environmentId),
        eq(environmentLinks.accountId, link.accountId),
        eq(environmentLinks.unlinking, false),
        eq(
          sql`coalesce(${environmentLinks.generation}, 'legacy-' || ${environmentLinks.linkedAt})`,
          link.generation,
        ),
      ),
    )}`;
}

export async function isActiveAccountLink(db: Database, environmentId: string, accountId: string) {
  return (await findEnvironmentLink(db, environmentId))?.accountId === accountId;
}

export async function timingSafeSecretMatch(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Refuses to serve a sealed Bot snapshot to a caller that does not prove device trust. Returns
 * `undefined` when the caller may read it.
 */
export async function refuseUntrustedDevice(
  request: Request,
  db: CloudApiDeps["db"],
  accountId: string,
  environmentId: string,
  headers: Record<string, string>,
): Promise<Response | undefined> {
  const presence = await getBotPresenceSnapshot(db, accountId, environmentId);
  if (await mayReadSnapshots(presence, request.headers.get(SNAPSHOT_READ_TOKEN_HEADER))) {
    return undefined;
  }
  return jsonResponse(
    {
      error: "device_trust_required",
      message:
        "This device does not hold the current key of the Computer. Connect to the Computer, then try again.",
    },
    403,
    headers,
  );
}
