import {
  readJsonBody,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import {
  botMigrationSnapshotUploadSchema,
  botPresenceSnapshotUploadSchema,
  botReadArchivePageUploadSchema,
  botReadSnapshotUploadSchema,
  CLOUD_ADMIN_SECRET_HEADER,
  cloudHeartbeatRequestSchema,
  cloudHibernateRequestSchema,
  cloudWakeRequestSchema,
  createCloudEnvironmentRequestSchema,
  MAX_PRESENCE_SNAPSHOT_BYTES,
  MAX_READ_SNAPSHOT_BYTES,
  migrationStageUploadSchema,
  sha256Hex,
  updateCloudPlanRequestSchema,
  type BotMigrationSnapshotResponse,
  type BotPresenceSnapshotResponse,
  type BotReadArchivePageResponse,
  type BotReadSnapshotResponse,
  type CloudEnvironmentRoute,
  type MigrationStageResponse,
} from "@sigo/cloud-environments/contract";
import {
  botMigrationSnapshotR2Key,
  findCloudEnvironment,
  getBotPresenceSnapshot,
  getBotReadSnapshotMeta,
  getCloudUsage,
  getOrInitAccountPlan,
  migrationStageR2Key,
  provisionCloudEnvironment,
  putBotPresenceSnapshot,
  putBotReadSnapshotMeta,
  readArchivePageR2Key,
  readSnapshotR2Key,
  setAccountPlan,
} from "@sigo/cloud-environments/server";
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

const MAX_CONTROL_BODY = 16_384;
const MAX_PRESENCE_BODY = Math.ceil((MAX_PRESENCE_SNAPSHOT_BYTES * 4) / 3) + 2048;
const MAX_READ_SNAPSHOT_BODY = Math.ceil((MAX_READ_SNAPSHOT_BYTES * 4) / 3) + 4096;

export interface CloudApiDeps {
  db: Database;
  cloudEnvironments: DurableObjectNamespace<CloudEnvironmentDO>;
  relay: RelayControlPort;
  storage: R2Bucket;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { ...headers, "Cache-Control": "no-store" },
  });
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | undefined> {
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

async function verifySignedEnvironment(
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

function activeLinkPredicate(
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

async function isActiveAccountLink(db: Database, environmentId: string, accountId: string) {
  return (await findEnvironmentLink(db, environmentId))?.accountId === accountId;
}

/** `GET /v1/cloud/usage`: returns daily cloud runtime usage, 80% warning, exhaustion, and Cloud environment list. */
export async function handleCloudUsage(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  db: Database,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, { methods: "GET", headers: "Authorization" });
  }
  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const accountId = await accounts.authenticate(request);
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const summary = await getCloudUsage(db, accountId);
  return jsonResponse(summary, 200, headers);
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

/** `PUT /v1/cloud/plan`: billing/admin-only update for account plan and daily runtime allowance (fails closed with 403 without `SIGO_CLOUD_ADMIN_SECRET`). */
export async function handleCloudPlan(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  db: Database,
  cloudAdminSecret: string | undefined,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, {
      methods: "PUT",
      headers: `Authorization, Content-Type, ${CLOUD_ADMIN_SECRET_HEADER}`,
    });
  }
  if (request.method !== "PUT") return new Response(null, { status: 405, headers });
  const accountId = await accounts.authenticate(request);
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);

  const expectedSecret = cloudAdminSecret?.trim();
  const providedSecret = request.headers.get(CLOUD_ADMIN_SECRET_HEADER)?.trim();
  if (
    !expectedSecret ||
    !providedSecret ||
    !(await timingSafeSecretMatch(providedSecret, expectedSecret))
  ) {
    return jsonResponse({ error: "billing_admin_required" }, 403, headers);
  }

  const parsed = updateCloudPlanRequestSchema.safeParse(
    await readJsonBody(request, MAX_CONTROL_BODY),
  );
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);
  await setAccountPlan(db, {
    accountId,
    plan: parsed.data.plan,
    ...(parsed.data.dailyLimitSeconds !== undefined && {
      dailyLimitSeconds: parsed.data.dailyLimitSeconds,
    }),
  });
  const summary = await getCloudUsage(db, accountId);
  return jsonResponse(summary, 200, headers);
}

/** `POST /v1/cloud/environments`: provisions a Cloud environment and initializes its `CloudEnvironmentDO`. */
export async function handleCreateCloudEnvironment(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, { methods: "POST", headers: "Authorization, Content-Type" });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  const accountId = await accounts.authenticate(request);
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const parsed = createCloudEnvironmentRequestSchema.safeParse(
    await readJsonBody(request, MAX_CONTROL_BODY),
  );
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

  const plan = await getOrInitAccountPlan(deps.db, accountId);
  if (plan.plan === "free" || plan.dailyLimitSeconds <= 0) {
    return jsonResponse({ error: "plan_upgrade_required" }, 402, headers);
  }

  const provisioned = await provisionCloudEnvironment(deps.db, {
    environmentId: parsed.data.environmentId,
    accountId,
    name: parsed.data.name,
  });
  if (provisioned.status === "taken") {
    return jsonResponse({ error: "environment_taken" }, 409, headers);
  }
  const stub = deps.cloudEnvironments.getByName(parsed.data.environmentId);
  const status = await stub.configure(parsed.data.environmentId, accountId);
  return jsonResponse(status, provisioned.status === "created" ? 201 : 200, headers);
}

/** Handles `/v1/cloud/environments/:id/{status|wake|hibernate|heartbeat|migration-export}`. */
export async function handleCloudEnvironmentAction(
  request: Request,
  route: CloudEnvironmentRoute,
  accounts: AccountService | undefined,
  config: AccountServiceConfig | undefined,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = config ? new WebCors(config.webOrigin) : undefined;
  const headers = cors ? cors.headers(request) : {};
  if (request.method === "OPTIONS" && cors) {
    return cors.preflight(request, {
      methods: "GET, POST",
      headers: "Authorization, Content-Type",
    });
  }

  const cloudEnv = await findCloudEnvironment(deps.db, route.environmentId);
  if (!cloudEnv) return jsonResponse({ error: "unknown_environment" }, 404, headers);

  // Migration export is zero-wake and remains accessible even when daily cloud quota is 100% exhausted.
  if (route.action === "migration-export") {
    if (request.method !== "GET") return new Response(null, { status: 405, headers });
    const accountId = accounts ? await accounts.authenticate(request) : undefined;
    if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
    if (cloudEnv.accountId !== accountId) {
      return jsonResponse({ error: "unknown_environment" }, 404, headers);
    }
    if (!cloudEnv.activeBackupKey) {
      return jsonResponse({ error: "backup_not_found" }, 404, headers);
    }
    const object = await deps.storage.get(cloudEnv.activeBackupKey);
    if (!object) return jsonResponse({ error: "backup_not_found" }, 404, headers);
    return new Response(await object.arrayBuffer(), {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "X-Sigo-Backup-Key": cloudEnv.activeBackupKey,
        "Cache-Control": "no-store",
      },
    });
  }

  const rawBody = request.method === "POST" ? await readBoundedText(request, MAX_CONTROL_BODY) : "";
  if (rawBody === undefined) return jsonResponse({ error: "invalid_request" }, 413, headers);

  let authorizedAccountId: string | undefined;
  if (accounts) {
    const sessionAccount = await accounts.authenticate(request);
    if (sessionAccount && sessionAccount === cloudEnv.accountId) {
      authorizedAccountId = sessionAccount;
    }
  }
  if (!authorizedAccountId) {
    const signed = await verifySignedEnvironment(request, route.environmentId, deps.db, rawBody);
    if (signed && signed.accountId === cloudEnv.accountId) {
      authorizedAccountId = signed.accountId;
    }
  }
  if (!authorizedAccountId) return jsonResponse({ error: "unauthorized" }, 401, headers);

  const stub = deps.cloudEnvironments.getByName(route.environmentId);
  await stub.configure(route.environmentId, cloudEnv.accountId);

  if (route.action === "status") {
    if (request.method !== "GET") return new Response(null, { status: 405, headers });
    const status = await stub.status();
    if (!status) return jsonResponse({ error: "unknown_environment" }, 404, headers);
    return jsonResponse(status, 200, headers);
  }

  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  let parsedJson: unknown = {};
  if (rawBody.trim().length > 0) {
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "invalid_request" }, 400, headers);
    }
  }

  if (route.action === "wake") {
    const parsed = cloudWakeRequestSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);
    if (parsed.data.linkGeneration !== undefined) {
      const link = await findEnvironmentLinkState(deps.db, route.environmentId);
      if (
        link?.accountId !== authorizedAccountId ||
        link.unlinking ||
        link.generation !== parsed.data.linkGeneration
      )
        return jsonResponse({ error: "link_changed" }, 412, headers);
    }
    const result = await stub.wake(parsed.data.reason);
    if (!result.ok) {
      return jsonResponse({ error: "quota_exhausted", status: result.status }, 402, headers);
    }
    return jsonResponse(result.status, 200, headers);
  }

  if (route.action === "hibernate") {
    const parsed = cloudHibernateRequestSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);
    const status = await stub.hibernate({
      ...(parsed.data.nextWakeAt !== undefined && { nextWakeAt: parsed.data.nextWakeAt }),
      ...(parsed.data.runtimeSecondsDelta !== undefined && {
        runtimeSecondsDelta: parsed.data.runtimeSecondsDelta,
      }),
      ...(parsed.data.settlementId !== undefined && { settlementId: parsed.data.settlementId }),
    });
    return jsonResponse(status, 200, headers);
  }

  const parsed = cloudHeartbeatRequestSchema.safeParse(parsedJson);
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);
  const result = await stub.heartbeat({
    ...(parsed.data.runtimeSecondsDelta !== undefined && {
      runtimeSecondsDelta: parsed.data.runtimeSecondsDelta,
    }),
    ...(parsed.data.settlementId !== undefined && { settlementId: parsed.data.settlementId }),
    ...(parsed.data.nextWakeAt !== undefined && { nextWakeAt: parsed.data.nextWakeAt }),
  });
  return jsonResponse(result, 200, headers);
}

/**
 * `PUT` / `GET /v1/environments/:id/bot-presence`:
 * - `PUT` (Host daemon, environment-signed): persists opaque environment-key-encrypted presence metadata.
 * - `GET` (Trusted device, Account Bearer): serves cached ciphertext annotated with live `queuedCount`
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
      headers: "Authorization, Content-Type",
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
      },
      activeLinkPredicate(deps.db, environmentId, link),
    );
    if (!saved) return jsonResponse({ error: "stale_snapshot" }, 409, headers);
    return jsonResponse({ snapshotSeq: saved.snapshotSeq }, 200, headers);
  }

  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const accountId = accounts ? await accounts.authenticate(request) : undefined;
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
  const body: BotPresenceSnapshotResponse = {
    environmentId: snapshot.environmentId,
    snapshotSeq: snapshot.snapshotSeq,
    keyId: snapshot.keyId,
    ciphertext: snapshot.ciphertext,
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
 * - `GET` (Trusted device, Account Bearer): fetches encrypted blob directly from R2 WITHOUT waking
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
      headers: "Authorization, Content-Type",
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
  const accountId = accounts ? await accounts.authenticate(request) : undefined;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const link = await findEnvironmentLink(deps.db, environmentId);
  if (!link || link.accountId !== accountId) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }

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
 * - `GET` (Trusted device, Account Bearer): fetches encrypted page directly from R2 with ZERO wake.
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
      headers: "Authorization, Content-Type",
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
  const accountId = accounts ? await accounts.authenticate(request) : undefined;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const link = await findEnvironmentLink(deps.db, environmentId);
  if (!link || link.accountId !== accountId) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }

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
  const accountId = await accounts.authenticate(request);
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
      headers: "Authorization, Content-Type",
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
  const accountId = accounts ? await accounts.authenticate(request) : undefined;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const link = await findEnvironmentLink(deps.db, environmentId);
  if (!link || link.accountId !== accountId) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }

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
