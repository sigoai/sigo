import { WebCors, type AccountService, type AccountServiceConfig } from "@sigo/accounts/server";
import {
  botMigrationSnapshotUploadSchema,
  MAX_READ_SNAPSHOT_BYTES,
  migrationStageUploadSchema,
  sha256Hex,
  SNAPSHOT_READ_TOKEN_HEADER,
  type BotMigrationSnapshotResponse,
  type MigrationStageResponse,
} from "@sigo/cloud-environments/contract";
import { botMigrationSnapshotR2Key, migrationStageR2Key } from "@sigo/cloud-environments/server";
import { findEnvironmentLink } from "@sigo/relay/server";

import {
  isActiveAccountLink,
  jsonResponse,
  MAX_READ_SNAPSHOT_BODY,
  refuseUntrustedDevice,
  verifySignedEnvironment,
  type CloudApiDeps,
} from "./cloud-api-support.ts";
import { readBoundedText } from "./request-body.ts";

// End-to-end encrypted staging for Local <-> Cloud Bot migration. The API Worker verifies Account ownership
// and ciphertext SHA-256 integrity only, so no plaintext ever enters R2 or D1.

/**
 * `PUT` / `GET` / `DELETE /v1/cloud/migrations/:migrationId`:
 * End-to-end encrypted R2 staging for Local <-> Cloud `BotMigrationBundle` transfers.
 * `apps/server` verifies only account ownership and ciphertext SHA-256 integrity; zero plaintext ever enters R2 or D1.
 */
export async function handleCloudMigrationStage(
  request: Request,
  migrationId: string,
  accounts: AccountService,
  config: AccountServiceConfig,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, {
      methods: "GET, PUT, DELETE",
      headers: "Authorization, Content-Type",
    });
  }
  const accountId = (await accounts.authenticate(request))?.accountId;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);

  const r2Key = migrationStageR2Key(accountId, migrationId);

  if (request.method === "PUT") {
    const rawBody = await readBoundedText(request, MAX_READ_SNAPSHOT_BODY);
    if (rawBody === undefined) return jsonResponse({ error: "payload_too_large" }, 413, headers);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "invalid_request" }, 400, headers);
    }
    const parsed = migrationStageUploadSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

    const computedHash = await sha256Hex(parsed.data.ciphertext);
    if (computedHash !== parsed.data.contentHash) {
      return jsonResponse({ error: "hash_mismatch" }, 400, headers);
    }

    const bytes = new TextEncoder().encode(parsed.data.ciphertext);
    if (bytes.byteLength > MAX_READ_SNAPSHOT_BYTES) {
      return jsonResponse({ error: "payload_too_large" }, 413, headers);
    }

    await deps.storage.put(r2Key, bytes, {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: { contentHash: parsed.data.contentHash },
    });
    return jsonResponse({ migrationId, byteLength: bytes.byteLength }, 200, headers);
  }

  if (request.method === "DELETE") {
    await deps.storage.delete(r2Key);
    return jsonResponse({ deleted: true }, 200, headers);
  }

  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const object = await deps.storage.get(r2Key);
  if (!object) return jsonResponse({ error: "migration_not_found" }, 404, headers);
  const ciphertext = await object.text();
  const contentHash = object.customMetadata?.["contentHash"] ?? (await sha256Hex(ciphertext));
  const body: MigrationStageResponse = {
    migrationId,
    contentHash,
    ciphertext,
    byteLength: object.size,
  };
  return jsonResponse(body, 200, headers);
}

/**
 * `PUT` / `GET /v1/environments/:id/bots/:botId/migration-snapshot`:
 * Zero-wake E2E-encrypted per-Bot migration snapshot stored in R2 so offline, hibernated,
 * or 100% quota-exhausted Bots can still migrate cleanly without waking the source container.
 */
export async function handleBotMigrationSnapshot(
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
    const parsed = botMigrationSnapshotUploadSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

    const computedHash = await sha256Hex(parsed.data.ciphertext);
    if (computedHash !== parsed.data.contentHash) {
      return jsonResponse({ error: "hash_mismatch" }, 400, headers);
    }

    const bytes = new TextEncoder().encode(parsed.data.ciphertext);
    if (bytes.byteLength > MAX_READ_SNAPSHOT_BYTES) {
      return jsonResponse({ error: "payload_too_large" }, 413, headers);
    }

    await deps.storage.put(botMigrationSnapshotR2Key(link.accountId, environmentId, botId), bytes, {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: {
        snapshotSeq: String(parsed.data.snapshotSeq),
        contentHash: parsed.data.contentHash,
        updatedAt: String(parsed.data.updatedAt),
      },
    });
    return jsonResponse(
      { snapshotSeq: parsed.data.snapshotSeq, byteLength: bytes.byteLength },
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

  const object = await deps.storage.get(botMigrationSnapshotR2Key(accountId, environmentId, botId));
  if (!object) return jsonResponse({ error: "snapshot_not_found" }, 404, headers);
  const ciphertext = await object.text();
  const snapshotSeq = Number.parseInt(object.customMetadata?.["snapshotSeq"] ?? "1", 10) || 1;
  const contentHash = object.customMetadata?.["contentHash"] ?? (await sha256Hex(ciphertext));
  const updatedAt = Number.parseInt(object.customMetadata?.["updatedAt"] ?? "0", 10) || 0;

  if (!(await isActiveAccountLink(deps.db, environmentId, accountId))) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }
  const body: BotMigrationSnapshotResponse = {
    environmentId,
    botId,
    snapshotSeq,
    contentHash,
    ciphertext,
    byteLength: object.size,
    updatedAt,
  };
  return jsonResponse(body, 200, headers);
}
