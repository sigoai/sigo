import { WebCors, type AccountService, type AccountServiceConfig } from "@sigo/accounts/server";
import {
  botPresenceSnapshotUploadSchema,
  botReadArchivePageUploadSchema,
  botReadSnapshotUploadSchema,
  MAX_READ_SNAPSHOT_BYTES,
  sha256Hex,
  SNAPSHOT_READ_TOKEN_HEADER,
  type BotPresenceSnapshotResponse,
  type BotReadArchivePageResponse,
  type BotReadSnapshotResponse,
} from "@sigo/cloud-environments/contract";
import {
  findCloudEnvironment,
  getBotPresenceSnapshot,
  getBotReadSnapshotMeta,
  getCloudUsage,
  mayReadSnapshots,
  putBotPresenceSnapshot,
  putBotReadSnapshotMeta,
  readArchivePageR2Key,
  readSnapshotR2Key,
} from "@sigo/cloud-environments/server";
import { findEnvironmentLink } from "@sigo/relay/server";

import {
  activeLinkPredicate,
  isActiveAccountLink,
  jsonResponse,
  MAX_PRESENCE_BODY,
  MAX_READ_SNAPSHOT_BODY,
  refuseUntrustedDevice,
  verifySignedEnvironment,
  type CloudApiDeps,
} from "./cloud-api-support.ts";
import { readBoundedText } from "./request-body.ts";

// Zero-wake Bot projections: Host-daemon signed ciphertext uploads and Account-scoped reads that never
// touch `CloudEnvironmentDO`, so hibernated or quota-locked environments still serve snapshots.

/**
 * `PUT` / `GET /v1/environments/:id/bot-presence`:
 * - `PUT` (Host daemon, environment-signed): persists opaque environment-key-encrypted presence metadata.
 * - `GET` (Trusted device, Account Bearer and read token): serves cached ciphertext annotated with live `queuedCount`
 *   and cloud status WITHOUT waking `CloudEnvironmentDO`.
 */
export async function handleBotPresenceSnapshot(
  request: Request,
  environmentId: string,
  accounts: AccountService | undefined,
  config: AccountServiceConfig | undefined,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = config ? new WebCors(config.webOrigin) : undefined;
  const headers = cors ? cors.headers(request) : {};
  if (request.method === "OPTIONS" && cors) {
    return cors.preflight(request, {
      methods: "GET, PUT",
      headers: `Authorization, Content-Type, ${SNAPSHOT_READ_TOKEN_HEADER}`,
    });
  }

  if (request.method === "PUT") {
    const rawBody = await readBoundedText(request, MAX_PRESENCE_BODY);
    if (rawBody === undefined) return jsonResponse({ error: "payload_too_large" }, 413, headers);
    const link = await verifySignedEnvironment(request, environmentId, deps.db, rawBody);
    if (!link) return jsonResponse({ error: "invalid_signature" }, 401, headers);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "invalid_request" }, 400, headers);
    }
    const parsed = botPresenceSnapshotUploadSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

    const saved = await putBotPresenceSnapshot(
      deps.db,
      {
        environmentId,
        accountId: link.accountId,
        snapshotSeq: parsed.data.snapshotSeq,
        keyId: parsed.data.keyId ?? null,
        ciphertext: parsed.data.ciphertext,
        updatedAt: parsed.data.updatedAt,
        readTokenHash: parsed.data.readTokenHash ?? null,
      },
      activeLinkPredicate(deps.db, environmentId, link),
    );
    if (!saved) return jsonResponse({ error: "stale_snapshot" }, 409, headers);
    return jsonResponse({ snapshotSeq: saved.snapshotSeq }, 200, headers);
  }

  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const accountId = accounts ? (await accounts.authenticate(request))?.accountId : undefined;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const link = await findEnvironmentLink(deps.db, environmentId);
  if (!link || link.accountId !== accountId) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }

  const snapshot = await getBotPresenceSnapshot(deps.db, accountId, environmentId);
  if (!snapshot) return jsonResponse({ error: "snapshot_not_found" }, 404, headers);

  // Zero-wake: query the Relay mailbox count over RelayControl and D1 mirrors only—NEVER touch CloudEnvironmentDO.
  const [queuedCount, cloudEnv, usage] = await Promise.all([
    deps.relay.queuedWebhookCount(environmentId, accountId),
    findCloudEnvironment(deps.db, environmentId),
    getCloudUsage(deps.db, accountId),
  ]);

  if (!(await isActiveAccountLink(deps.db, environmentId, accountId))) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }
  const ownsCloud = cloudEnv?.accountId === accountId;
  const readToken = request.headers.get(SNAPSHOT_READ_TOKEN_HEADER);
  const body: BotPresenceSnapshotResponse = {
    environmentId: snapshot.environmentId,
    snapshotSeq: snapshot.snapshotSeq,
    keyId: snapshot.keyId,
    // The counts belong to the Account. The sealed content is for Trusted devices only.
    ciphertext: (await mayReadSnapshots(snapshot, readToken)) ? snapshot.ciphertext : "",
    updatedAt: snapshot.updatedAt,
    queuedCount,
    cloudState: ownsCloud ? cloudEnv.state : null,
    quotaExhausted: ownsCloud && usage.exhausted,
  };
  return jsonResponse(body, 200, headers);
}

/**
 * `PUT` / `GET /v1/environments/:id/bots/:botId/read-snapshot`:
 * - `PUT` (Host daemon, environment-signed): stores opaque ciphertext blob in R2 and metadata in D1.
 * - `GET` (Trusted device, Account Bearer and read token): fetches encrypted blob directly from R2 WITHOUT waking
 *   a Hibernated or quota-locked `CloudEnvironmentDO`.
 */
export async function handleBotReadSnapshot(
  request: Request,
  environmentId: string,
  botId: string,
  accounts: AccountService | undefined,
  config: AccountServiceConfig | undefined,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = config ? new WebCors(config.webOrigin) : undefined;
  const headers = cors ? cors.headers(request) : {};
  if (request.method === "OPTIONS" && cors) {
    return cors.preflight(request, {
      methods: "GET, PUT",
      headers: `Authorization, Content-Type, ${SNAPSHOT_READ_TOKEN_HEADER}`,
    });
  }

  if (request.method === "PUT") {
    const rawBody = await readBoundedText(request, MAX_READ_SNAPSHOT_BODY);
    if (rawBody === undefined) return jsonResponse({ error: "payload_too_large" }, 413, headers);
    const link = await verifySignedEnvironment(request, environmentId, deps.db, rawBody);
    if (!link) return jsonResponse({ error: "invalid_signature" }, 401, headers);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "invalid_request" }, 400, headers);
    }
    const parsed = botReadSnapshotUploadSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

    const computedHash = await sha256Hex(parsed.data.ciphertext);
    if (computedHash !== parsed.data.contentHash) {
      return jsonResponse({ error: "hash_mismatch" }, 400, headers);
    }

    const r2Key = readSnapshotR2Key(link.accountId, environmentId, botId, parsed.data.snapshotSeq);
    const bytes = new TextEncoder().encode(parsed.data.ciphertext);
    if (bytes.byteLength > MAX_READ_SNAPSHOT_BYTES) {
      return jsonResponse({ error: "payload_too_large" }, 413, headers);
    }

    // Write R2 blob first, then CAS-update D1 metadata; clean up on stale sequence.
    await deps.storage.put(r2Key, bytes, {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    const saved = await putBotReadSnapshotMeta(
      deps.db,
      {
        environmentId,
        accountId: link.accountId,
        botId,
        snapshotSeq: parsed.data.snapshotSeq,
        r2Key,
        contentHash: parsed.data.contentHash,
        byteLength: bytes.byteLength,
        updatedAt: parsed.data.updatedAt,
      },
      activeLinkPredicate(deps.db, environmentId, link),
    );
    if (!saved) {
      await deps.storage.delete(r2Key);
      return jsonResponse({ error: "stale_snapshot" }, 409, headers);
    }
    if (saved.supersededR2Key) {
      await deps.storage.delete(saved.supersededR2Key);
    }
    return jsonResponse(
      { snapshotSeq: saved.snapshot.snapshotSeq, byteLength: saved.snapshot.byteLength },
      200,
      headers,
    );
  }

  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const accountId = accounts ? (await accounts.authenticate(request))?.accountId : undefined;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const link = await findEnvironmentLink(deps.db, environmentId);
  if (!link || link.accountId !== accountId) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }

  const refused = await refuseUntrustedDevice(request, deps.db, accountId, environmentId, headers);
  if (refused) return refused;

  // Zero-wake: reads strictly from D1 metadata + R2 blob without calling CloudEnvironmentDO.
  const meta = await getBotReadSnapshotMeta(deps.db, accountId, environmentId, botId);
  if (!meta) return jsonResponse({ error: "snapshot_not_found" }, 404, headers);
  const object = await deps.storage.get(meta.r2Key);
  if (!object) return jsonResponse({ error: "snapshot_not_found" }, 404, headers);
  const ciphertext = await object.text();

  if (!(await isActiveAccountLink(deps.db, environmentId, accountId))) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }
  const body: BotReadSnapshotResponse = {
    environmentId: meta.environmentId,
    botId: meta.botId,
    snapshotSeq: meta.snapshotSeq,
    contentHash: meta.contentHash,
    ciphertext,
    byteLength: meta.byteLength,
    updatedAt: meta.updatedAt,
  };
  return jsonResponse(body, 200, headers);
}

/**
 * `PUT` / `GET /v1/environments/:id/bots/:botId/read-snapshot/pages/:pageId`:
 * Generational R2 cold-archive pages for older Bot conversation history.
 * - `PUT` (Host daemon, environment-signed): stores opaque ciphertext page in R2.
 * - `GET` (Trusted device, Account Bearer and read token): fetches encrypted page directly from R2 with ZERO wake.
 */
export async function handleBotReadArchivePage(
  request: Request,
  environmentId: string,
  botId: string,
  pageId: string,
  accounts: AccountService | undefined,
  config: AccountServiceConfig | undefined,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = config ? new WebCors(config.webOrigin) : undefined;
  const headers = cors ? cors.headers(request) : {};
  if (request.method === "OPTIONS" && cors) {
    return cors.preflight(request, {
      methods: "GET, PUT",
      headers: `Authorization, Content-Type, ${SNAPSHOT_READ_TOKEN_HEADER}`,
    });
  }

  if (request.method === "PUT") {
    const rawBody = await readBoundedText(request, MAX_READ_SNAPSHOT_BODY);
    if (rawBody === undefined) return jsonResponse({ error: "payload_too_large" }, 413, headers);
    const link = await verifySignedEnvironment(request, environmentId, deps.db, rawBody);
    if (!link) return jsonResponse({ error: "invalid_signature" }, 401, headers);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "invalid_request" }, 400, headers);
    }
    const parsed = botReadArchivePageUploadSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

    const computedHash = await sha256Hex(parsed.data.ciphertext);
    if (computedHash !== parsed.data.contentHash) {
      return jsonResponse({ error: "hash_mismatch" }, 400, headers);
    }

    const bytes = new TextEncoder().encode(parsed.data.ciphertext);
    if (bytes.byteLength > MAX_READ_SNAPSHOT_BYTES) {
      return jsonResponse({ error: "payload_too_large" }, 413, headers);
    }

    await deps.storage.put(
      readArchivePageR2Key(link.accountId, environmentId, botId, pageId),
      bytes,
      {
        httpMetadata: { contentType: "application/octet-stream" },
        customMetadata: {
          contentHash: parsed.data.contentHash,
          updatedAt: String(parsed.data.updatedAt),
        },
      },
    );
    return jsonResponse({ pageId, byteLength: bytes.byteLength }, 200, headers);
  }

  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const accountId = accounts ? (await accounts.authenticate(request))?.accountId : undefined;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const link = await findEnvironmentLink(deps.db, environmentId);
  if (!link || link.accountId !== accountId) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }

  const refused = await refuseUntrustedDevice(request, deps.db, accountId, environmentId, headers);
  if (refused) return refused;

  const object = await deps.storage.get(
    readArchivePageR2Key(accountId, environmentId, botId, pageId),
  );
  if (!object) return jsonResponse({ error: "snapshot_not_found" }, 404, headers);
  const ciphertext = await object.text();
  const contentHash = object.customMetadata?.["contentHash"] ?? (await sha256Hex(ciphertext));

  if (!(await isActiveAccountLink(deps.db, environmentId, accountId))) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }
  const body: BotReadArchivePageResponse = {
    environmentId,
    botId,
    pageId,
    contentHash,
    ciphertext,
    byteLength: object.size,
  };
  return jsonResponse(body, 200, headers);
}
