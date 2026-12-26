import { z } from "zod";

/** Migration namespace for the `@sigo/cloud-environments` bounded context (ADR-0030, ADR-0031). */
export const CLOUD_ENVIRONMENTS_NAMESPACE = "cloud-environments" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/cloud-environments` DO storage. */
export const CLOUD_ENVIRONMENTS_TABLE_PREFIX = "cloud_env_" as const;

/** Migration namespace for the sealed webhook mailbox inside `EnvironmentRelay` DO SQLite. */
export const SEALED_WEBHOOK_NAMESPACE = "sealed-webhook" as const;

/** Required SQLite table/index/trigger prefix for `SealedWebhookMailbox` DO storage. */
export const SEALED_WEBHOOK_TABLE_PREFIX = "webhook_" as const;

export const CLOUD_ENVIRONMENT_STATES = ["running", "hibernated", "waking"] as const;
export type CloudEnvironmentState = (typeof CLOUD_ENVIRONMENT_STATES)[number];

export const CLOUD_PLAN_TIERS = ["free", "pro", "max"] as const;
export type CloudPlanTier = (typeof CLOUD_PLAN_TIERS)[number];

/** Default daily cloud runtime limits in seconds (ADR-0046: free = 0, pro = 1h/day, max = 4h/day). */
export const DEFAULT_PLAN_LIMITS_SECONDS: Readonly<Record<CloudPlanTier, number>> = {
  free: 0,
  pro: 3600,
  max: 4 * 3600,
};

/** Usage ratio at which the 80% daily warning state activates (ADR-0046, Decision 0054). */
export const CLOUD_QUOTA_WARNING_RATIO = 0.8;

/** Maximum inbound webhook body size accepted before sealing in Worker memory (256 KiB). */
export const MAX_WEBHOOK_PAYLOAD_BYTES: number = 256 * 1024;

/** Maximum serialized inbound webhook header size accepted before sealing (16 KiB). */
export const MAX_WEBHOOK_HEADERS_BYTES: number = 16 * 1024;

/** Maximum encrypted `BotPresenceSnapshot` payload size (64 KiB). */
export const MAX_PRESENCE_SNAPSHOT_BYTES: number = 64 * 1024;

/** Maximum encrypted `EncryptedBotReadSnapshot` payload size stored in R2 (10 MiB). */
export const MAX_READ_SNAPSHOT_BYTES: number = 10 * 1024 * 1024;

/** Maximum R2 `DirectoryBackup` payload size (100 MiB). */
export const MAX_DIRECTORY_BACKUP_BYTES: number = 100 * 1024 * 1024;

/** Keepalive interval and timeout used by `CloudEnvironmentDO` across DO eviction resets. */
export const CLOUD_KEEPALIVE_INTERVAL_MS = 15_000;
export const CLOUD_KEEPALIVE_TIMEOUT_MS = 60_000;

// WebSocket control frames for sealed webhook delivery over `RelayConnector` (`EnvironmentRelay`).
export const RELAY_WEBHOOK_DELIVER = "webhook:deliver ";
export const RELAY_WEBHOOK_ACK = "webhook:ack ";
export const RELAY_WEBHOOK_DRAIN = "webhook:drain";

// WebSocket control frames for authenticated remote Live Preview tunneling over `RelayConnector`.
export const RELAY_PREVIEW_REQUEST = "preview:req ";
export const RELAY_PREVIEW_RESPONSE = "preview:res ";

/** Header carrying the `snapshotReadToken` of a device that reads Bot snapshots. */
export const SNAPSHOT_READ_TOKEN_HEADER = "X-Sigo-Snapshot-Read-Token";

/** Header carrying the billing/admin secret required for `PUT /v1/cloud/plan`. */
export const CLOUD_ADMIN_SECRET_HEADER = "X-Sigo-Cloud-Admin-Secret";

export const uuidPattern: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const sha256HexPattern: RegExp = /^[0-9a-f]{64}$/;
export const environmentKeyPattern: RegExp = /^[A-Za-z0-9_-]{87}$/;
export const base64UrlPattern: RegExp = /^[A-Za-z0-9_-]+$/;
export const botIdPattern: RegExp = /^[A-Za-z0-9._-]{1,128}$/;
export const archivePageIdPattern: RegExp = /^[A-Za-z0-9._-]{1,64}$/;

export const cloudEnvironmentStateSchema: z.ZodEnum<{
  running: "running";
  hibernated: "hibernated";
  waking: "waking";
}> = z.enum(CLOUD_ENVIRONMENT_STATES);

export const cloudPlanTierSchema: z.ZodEnum<{
  free: "free";
  pro: "pro";
  max: "max";
}> = z.enum(CLOUD_PLAN_TIERS);
