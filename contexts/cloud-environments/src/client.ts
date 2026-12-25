import {
  botMigrationSnapshotPath,
  botMigrationSnapshotResponseSchema,
  botPresenceSnapshotPath,
  botPresenceSnapshotResponseSchema,
  botReadArchivePagePath,
  botReadArchivePageResponseSchema,
  botReadSnapshotPath,
  botReadSnapshotResponseSchema,
  CLOUD_ADMIN_SECRET_HEADER,
  CLOUD_ENVIRONMENTS_PATH,
  CLOUD_PLAN_PATH,
  CLOUD_USAGE_PATH,
  cloudEnvironmentMigrationExportPath,
  cloudEnvironmentPath,
  cloudEnvironmentStatusSchema,
  cloudEnvironmentWakePath,
  cloudUsageSummarySchema,
  migrationStagePath,
  migrationStageResponseSchema,
  SNAPSHOT_READ_TOKEN_HEADER,
  snapshotReadToken,
  webhookRouteRepointPath,
  type BotMigrationSnapshotResponse,
  type BotPresenceSnapshotResponse,
  type BotReadArchivePageResponse,
  type BotReadSnapshotResponse,
  type CloudEnvironmentStatus,
  type CloudPlanTier,
  type CloudUsageSummary,
  type MigrationStageResponse,
} from "./contract.ts";

export interface CloudClientOptions {
  serviceOrigin: string;
  bearerToken: string;
  fetch?: typeof globalThis.fetch;
}

/**
 * Requests one sealed snapshot as a device that holds the snapshot key `keyBase64Url`. Returns `null`
 * when there is none, and when the Service does not accept the key: this device then has to connect
 * to the Computer, which hands the current key to Trusted devices only.
 */
async function requestSnapshot(
  options: CloudClientOptions,
  path: string,
  environmentId: string,
  keyBase64Url: string | undefined,
): Promise<Response | null> {
  const response = await resolveFetch(options.fetch)(new URL(path, options.serviceOrigin), {
    headers: {
      Authorization: `Bearer ${options.bearerToken}`,
      ...(keyBase64Url && {
        [SNAPSHOT_READ_TOKEN_HEADER]: await snapshotReadToken(keyBase64Url, environmentId),
      }),
    },
  });
  return response.status === 404 || response.status === 403 ? null : response;
}

function resolveFetch(custom?: typeof globalThis.fetch): typeof globalThis.fetch {
  return custom ?? globalThis.fetch;
}

export class CloudRequestError extends Error {
  override name = "CloudRequestError";
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Fetches the signed-in account's daily cloud usage summary and Cloud environments list. */
export async function fetchCloudUsage(
  options: CloudClientOptions,
  signal?: AbortSignal,
): Promise<CloudUsageSummary> {
  const response = await resolveFetch(options.fetch)(
    new URL(CLOUD_USAGE_PATH, options.serviceOrigin),
    {
      headers: { Authorization: `Bearer ${options.bearerToken}` },
      ...(signal && { signal }),
    },
  );
  if (!response.ok) {
    throw new CloudRequestError(
      `Failed to fetch cloud usage (${response.status}).`,
      response.status,
    );
  }
  return cloudUsageSummarySchema.parse(await response.json());
}

/** Read the current runtime status without requesting a wake. */
export async function fetchCloudEnvironmentStatus(
  options: CloudClientOptions,
  environmentId: string,
  signal?: AbortSignal,
): Promise<CloudEnvironmentStatus> {
  const response = await resolveFetch(options.fetch)(
    new URL(cloudEnvironmentPath(environmentId), options.serviceOrigin),
    {
      headers: { Authorization: `Bearer ${options.bearerToken}` },
      redirect: "error",
      ...(signal && { signal }),
    },
  );
  if (!response.ok) {
    throw new CloudRequestError(
      `Failed to fetch cloud environment (${response.status}).`,
      response.status,
    );
  }
  return cloudEnvironmentStatusSchema.parse(await response.json());
}

/** Provisions a Cloud environment under the signed-in account. */
export async function createCloudEnvironment(
  options: CloudClientOptions,
  input: { environmentId: string; name: string; publicKey?: string },
): Promise<CloudEnvironmentStatus> {
  const response = await resolveFetch(options.fetch)(
    new URL(CLOUD_ENVIRONMENTS_PATH, options.serviceOrigin),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) {
    throw new CloudRequestError(
      `Failed to provision cloud environment (${response.status}).`,
      response.status,
    );
  }
  return cloudEnvironmentStatusSchema.parse(await response.json());
}

/** Requests wake-up for a Hibernated Cloud environment (returns 402 if daily quota is exhausted). */
export async function wakeCloudEnvironment(
  options: CloudClientOptions,
  environmentId: string,
  reason?: string,
  { signal, linkGeneration }: { signal?: AbortSignal; linkGeneration?: string } = {},
): Promise<
  { ok: true; status: CloudEnvironmentStatus } | { ok: false; reason: "quota_exhausted" }
> {
  const response = await resolveFetch(options.fetch)(
    new URL(cloudEnvironmentWakePath(environmentId), options.serviceOrigin),
    {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${options.bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ reason, linkGeneration }),
      ...(signal && { signal }),
    },
  );
  if (response.status === 402) {
    return { ok: false, reason: "quota_exhausted" };
  }
  if (!response.ok) {
    throw new CloudRequestError(
      `Failed to wake cloud environment (${response.status}).`,
      response.status,
    );
  }
  return { ok: true, status: cloudEnvironmentStatusSchema.parse(await response.json()) };
}

/** Fetches the encrypted `BotPresenceSnapshot` (with live `queuedCount`) without waking the container. */
export async function fetchBotPresenceSnapshot(
  options: CloudClientOptions,
  environmentId: string,
  keyBase64Url?: string,
): Promise<BotPresenceSnapshotResponse | null> {
  const response = await requestSnapshot(
    options,
    botPresenceSnapshotPath(environmentId),
    environmentId,
    keyBase64Url,
  );
  if (!response) return null;
  if (!response.ok) {
    throw new Error(`Failed to fetch Bot presence snapshot (${response.status}).`);
  }
  return botPresenceSnapshotResponseSchema.parse(await response.json());
}

/** Fetches an encrypted Bot read snapshot from R2 without waking a Hibernated or quota-locked container. */
export async function fetchBotReadSnapshot(
  options: CloudClientOptions,
  environmentId: string,
  botId: string,
  keyBase64Url?: string,
): Promise<BotReadSnapshotResponse | null> {
  const response = await requestSnapshot(
    options,
    botReadSnapshotPath(environmentId, botId),
    environmentId,
    keyBase64Url,
  );
  if (!response) return null;
  if (!response.ok) {
    throw new Error(`Failed to fetch Bot read snapshot (${response.status}).`);
  }
  return botReadSnapshotResponseSchema.parse(await response.json());
}

/** Downloads the latest R2 `DirectoryBackup` export for migrating a Bot back to local, even when quota-locked. */
export async function downloadCloudMigrationExport(
  options: CloudClientOptions,
  environmentId: string,
): Promise<Uint8Array | null> {
  const response = await resolveFetch(options.fetch)(
    new URL(cloudEnvironmentMigrationExportPath(environmentId), options.serviceOrigin),
    {
      headers: { Authorization: `Bearer ${options.bearerToken}` },
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to download cloud migration export (${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** Fetches a generational encrypted R2 cold-archive page without waking the container. */
export async function fetchBotReadArchivePage(
  options: CloudClientOptions,
  environmentId: string,
  botId: string,
  pageId: string,
  keyBase64Url?: string,
): Promise<BotReadArchivePageResponse | null> {
  const response = await requestSnapshot(
    options,
    botReadArchivePagePath(environmentId, botId, pageId),
    environmentId,
    keyBase64Url,
  );
  if (!response) return null;
  if (!response.ok) {
    throw new Error(`Failed to fetch Bot archive page (${response.status}).`);
  }
  return botReadArchivePageResponseSchema.parse(await response.json());
}

/** Fetches a zero-wake E2E-encrypted Bot migration snapshot from R2 (works when offline, hibernated, or quota-exhausted). */
export async function fetchBotMigrationSnapshot(
  options: CloudClientOptions,
  environmentId: string,
  botId: string,
  keyBase64Url?: string,
): Promise<BotMigrationSnapshotResponse | null> {
  const response = await requestSnapshot(
    options,
    botMigrationSnapshotPath(environmentId, botId),
    environmentId,
    keyBase64Url,
  );
  if (!response) return null;
  if (!response.ok) {
    throw new Error(`Failed to fetch Bot migration snapshot (${response.status}).`);
  }
  return botMigrationSnapshotResponseSchema.parse(await response.json());
}

/** Updates the signed-in account's cloud plan tier (requires server-side billing/admin secret). */
export async function updateCloudPlan(
  options: CloudClientOptions & { readonly adminSecret?: string | undefined },
  input: {
    readonly plan: CloudPlanTier;
    readonly dailyLimitSeconds?: number | undefined;
  },
): Promise<CloudUsageSummary> {
  const response = await resolveFetch(options.fetch)(
    new URL(CLOUD_PLAN_PATH, options.serviceOrigin),
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${options.bearerToken}`,
        "Content-Type": "application/json",
        ...(options.adminSecret !== undefined && {
          [CLOUD_ADMIN_SECRET_HEADER]: options.adminSecret,
        }),
      },
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to update cloud plan (${response.status}).`);
  }
  return cloudUsageSummarySchema.parse(await response.json());
}

/** Uploads an E2E-encrypted `BotMigrationBundle` ciphertext to R2 staging (`apps/server` never sees plaintext). */
export async function stageEncryptedMigrationBundle(
  options: CloudClientOptions,
  migrationId: string,
  input: { readonly ciphertext: string; readonly contentHash: string },
): Promise<{ readonly migrationId: string; readonly byteLength: number }> {
  const response = await resolveFetch(options.fetch)(
    new URL(migrationStagePath(migrationId), options.serviceOrigin),
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${options.bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to stage encrypted migration bundle (${response.status}).`);
  }
  const json: unknown = await response.json();
  if (
    typeof json !== "object" ||
    json === null ||
    !("byteLength" in json) ||
    typeof json.byteLength !== "number"
  ) {
    throw new Error("Invalid migration stage response.");
  }
  return { migrationId, byteLength: json.byteLength };
}

/** Fetches an E2E-encrypted `BotMigrationBundle` ciphertext from R2 staging. */
export async function fetchEncryptedMigrationBundle(
  options: CloudClientOptions,
  migrationId: string,
): Promise<MigrationStageResponse | null> {
  const response = await resolveFetch(options.fetch)(
    new URL(migrationStagePath(migrationId), options.serviceOrigin),
    {
      headers: { Authorization: `Bearer ${options.bearerToken}` },
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to fetch encrypted migration bundle (${response.status}).`);
  }
  return migrationStageResponseSchema.parse(await response.json());
}

/** Deletes a staged E2E-encrypted migration bundle from R2 once destination import succeeds. */
export async function deleteEncryptedMigrationBundle(
  options: CloudClientOptions,
  migrationId: string,
): Promise<void> {
  const response = await resolveFetch(options.fetch)(
    new URL(migrationStagePath(migrationId), options.serviceOrigin),
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${options.bearerToken}` },
    },
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(`Failed to delete staged migration bundle (${response.status}).`);
  }
}

/** Atomically repoints an external Webhook route to the destination environment without changing its public URL. */
export async function repointWebhookRouteClient(
  options: CloudClientOptions,
  routeId: string,
  input: { readonly targetEnvironmentId: string; readonly targetIngressPublicKey: string },
): Promise<void> {
  const response = await resolveFetch(options.fetch)(
    new URL(webhookRouteRepointPath(routeId), options.serviceOrigin),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to repoint webhook route ${routeId} (${response.status}).`);
  }
}

export * from "./contract.ts";
export * from "./sealed-snapshot.ts";
