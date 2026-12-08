import { MAX_ENVIRONMENT_NAME } from "@sigo/relay/contract";
import { z } from "zod";

import {
  INGRESS_PUBLIC_KEY_PATTERN,
  sealedWebhookBoxSchema,
  type SealedWebhookBox,
} from "./domain/sealed-box.ts";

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

export const CLOUD_PLAN_TIERS = ["free", "trial", "pro"] as const;
export type CloudPlanTier = (typeof CLOUD_PLAN_TIERS)[number];

/** Default monthly cloud runtime limits in seconds (free local-only = 0, trial = 10h, pro = 100h). */
export const DEFAULT_PLAN_LIMITS_SECONDS: Readonly<Record<CloudPlanTier, number>> = {
  free: 0,
  trial: 10 * 3600,
  pro: 100 * 3600,
};

/** Usage ratio at which the 80% warning state ("20% left this month") activates (Decision 0054). */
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

/** Header carrying the billing/admin secret required for `PUT /v1/cloud/plan`. */
export const CLOUD_ADMIN_SECRET_HEADER = "X-Sigo-Cloud-Admin-Secret";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha256HexPattern = /^[0-9a-f]{64}$/;
const environmentKeyPattern = /^[A-Za-z0-9_-]{87}$/;
const base64UrlPattern = /^[A-Za-z0-9_-]+$/;
const botIdPattern = /^[A-Za-z0-9._-]{1,128}$/;
const archivePageIdPattern = /^[A-Za-z0-9._-]{1,64}$/;

export const cloudEnvironmentStateSchema: z.ZodEnum<{
  running: "running";
  hibernated: "hibernated";
  waking: "waking";
}> = z.enum(CLOUD_ENVIRONMENT_STATES);

export const cloudPlanTierSchema: z.ZodEnum<{
  free: "free";
  trial: "trial";
  pro: "pro";
}> = z.enum(CLOUD_PLAN_TIERS);

export const createCloudEnvironmentRequestSchema: z.ZodObject<{
  environmentId: z.ZodString;
  name: z.ZodString;
  publicKey: z.ZodOptional<z.ZodString>;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  name: z.string().trim().min(1).max(MAX_ENVIRONMENT_NAME),
  publicKey: z.string().regex(environmentKeyPattern).optional(),
});
export type CreateCloudEnvironmentRequest = z.infer<typeof createCloudEnvironmentRequestSchema>;

export const cloudEnvironmentStatusSchema: z.ZodObject<{
  environmentId: z.ZodString;
  accountId: z.ZodString;
  state: typeof cloudEnvironmentStateSchema;
  containerInstanceId: z.ZodNullable<z.ZodString>;
  startedAt: z.ZodNullable<z.ZodNumber>;
  hibernatedAt: z.ZodNullable<z.ZodNumber>;
  lastHeartbeatAt: z.ZodNullable<z.ZodNumber>;
  nextWakeAt: z.ZodNullable<z.ZodNumber>;
  activeBackupKey: z.ZodNullable<z.ZodString>;
  quotaExhausted: z.ZodBoolean;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  accountId: z.string().min(1).max(128),
  state: cloudEnvironmentStateSchema,
  containerInstanceId: z.string().nullable(),
  startedAt: z.number().int().nullable(),
  hibernatedAt: z.number().int().nullable(),
  lastHeartbeatAt: z.number().int().nullable(),
  nextWakeAt: z.number().int().nullable(),
  activeBackupKey: z.string().nullable(),
  quotaExhausted: z.boolean(),
});
export type CloudEnvironmentStatus = z.infer<typeof cloudEnvironmentStatusSchema>;

export const cloudWakeRequestSchema: z.ZodObject<{
  reason: z.ZodOptional<z.ZodString>;
}> = z.object({
  reason: z.string().min(1).max(64).optional(),
});
export type CloudWakeRequest = z.infer<typeof cloudWakeRequestSchema>;

export const cloudHibernateRequestSchema: z.ZodObject<{
  nextWakeAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  runtimeSecondsDelta: z.ZodOptional<z.ZodNumber>;
  settlementId: z.ZodOptional<z.ZodString>;
}> = z.object({
  nextWakeAt: z.number().int().nonnegative().nullable().optional(),
  runtimeSecondsDelta: z.number().int().nonnegative().max(86_400).optional(),
  settlementId: z.string().min(8).max(128).optional(),
});
export type CloudHibernateRequest = z.infer<typeof cloudHibernateRequestSchema>;

export const cloudHeartbeatRequestSchema: z.ZodObject<{
  runtimeSecondsDelta: z.ZodOptional<z.ZodNumber>;
  settlementId: z.ZodOptional<z.ZodString>;
  nextWakeAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
}> = z.object({
  runtimeSecondsDelta: z.number().int().nonnegative().max(86_400).optional(),
  settlementId: z.string().min(8).max(128).optional(),
  nextWakeAt: z.number().int().nonnegative().nullable().optional(),
});
export type CloudHeartbeatRequest = z.infer<typeof cloudHeartbeatRequestSchema>;

export const updateCloudPlanRequestSchema: z.ZodObject<{
  plan: typeof cloudPlanTierSchema;
  monthlyLimitSeconds: z.ZodOptional<z.ZodNumber>;
  trialEndsAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
}> = z.object({
  plan: cloudPlanTierSchema,
  monthlyLimitSeconds: z.number().int().nonnegative().optional(),
  trialEndsAt: z.number().int().nonnegative().nullable().optional(),
});
export type UpdateCloudPlanRequest = z.infer<typeof updateCloudPlanRequestSchema>;

export const cloudEnvironmentSummarySchema: z.ZodObject<{
  environmentId: z.ZodString;
  name: z.ZodString;
  state: typeof cloudEnvironmentStateSchema;
  activeBackupKey: z.ZodNullable<z.ZodString>;
  updatedAt: z.ZodNumber;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  name: z.string(),
  state: cloudEnvironmentStateSchema,
  activeBackupKey: z.string().nullable(),
  updatedAt: z.number().int(),
});
export type CloudEnvironmentSummary = z.infer<typeof cloudEnvironmentSummarySchema>;

export const cloudUsageSummarySchema: z.ZodObject<{
  accountId: z.ZodString;
  month: z.ZodString;
  plan: typeof cloudPlanTierSchema;
  limitSeconds: z.ZodNumber;
  usedSeconds: z.ZodNumber;
  remainingSeconds: z.ZodNumber;
  usageRatio: z.ZodNumber;
  warning80: z.ZodBoolean;
  exhausted: z.ZodBoolean;
  trialEnded: z.ZodBoolean;
  resetsAt: z.ZodString;
  environments: z.ZodArray<typeof cloudEnvironmentSummarySchema>;
}> = z.object({
  accountId: z.string(),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  plan: cloudPlanTierSchema,
  limitSeconds: z.number().int().nonnegative(),
  usedSeconds: z.number().int().nonnegative(),
  remainingSeconds: z.number().int().nonnegative(),
  usageRatio: z.number().nonnegative(),
  warning80: z.boolean(),
  exhausted: z.boolean(),
  trialEnded: z.boolean(),
  resetsAt: z.string(),
  environments: z.array(cloudEnvironmentSummarySchema),
});
export type CloudUsageSummary = z.infer<typeof cloudUsageSummarySchema>;

export const registerWebhookRouteRequestSchema: z.ZodObject<{
  routeId: z.ZodString;
  botId: z.ZodString;
  environmentId: z.ZodString;
  ingressPublicKey: z.ZodString;
  tokenHash: z.ZodString;
}> = z.object({
  routeId: z.string().regex(uuidPattern),
  botId: z.string().regex(botIdPattern),
  environmentId: z.string().regex(uuidPattern),
  ingressPublicKey: z.string().regex(INGRESS_PUBLIC_KEY_PATTERN),
  tokenHash: z.string().regex(sha256HexPattern),
});
export type RegisterWebhookRouteRequest = z.infer<typeof registerWebhookRouteRequestSchema>;

export const repointWebhookRouteRequestSchema: z.ZodObject<{
  targetEnvironmentId: z.ZodString;
  targetIngressPublicKey: z.ZodString;
}> = z.object({
  targetEnvironmentId: z.string().regex(uuidPattern),
  targetIngressPublicKey: z.string().regex(INGRESS_PUBLIC_KEY_PATTERN),
});
export type RepointWebhookRouteRequest = z.infer<typeof repointWebhookRouteRequestSchema>;

export const sealedWebhookDeliverySchema: z.ZodObject<{
  deliveryId: z.ZodString;
  routeId: z.ZodString;
  botId: z.ZodString;
  receivedAt: z.ZodNumber;
  box: typeof sealedWebhookBoxSchema;
}> = z.object({
  deliveryId: z.string().regex(uuidPattern),
  routeId: z.string().regex(uuidPattern),
  botId: z.string().regex(botIdPattern),
  receivedAt: z.number().int().nonnegative(),
  box: sealedWebhookBoxSchema,
});
export type SealedWebhookDelivery = z.infer<typeof sealedWebhookDeliverySchema>;

export const webhookMailboxResponseSchema: z.ZodObject<{
  queuedCount: z.ZodNumber;
  deliveries: z.ZodArray<typeof sealedWebhookDeliverySchema>;
}> = z.object({
  queuedCount: z.number().int().nonnegative(),
  deliveries: z.array(sealedWebhookDeliverySchema),
});
export type WebhookMailboxResponse = z.infer<typeof webhookMailboxResponseSchema>;

export const botPresenceSnapshotUploadSchema: z.ZodObject<{
  snapshotSeq: z.ZodNumber;
  keyId: z.ZodOptional<z.ZodString>;
  ciphertext: z.ZodString;
  updatedAt: z.ZodNumber;
}> = z.object({
  snapshotSeq: z.number().int().positive(),
  keyId: z.string().min(1).max(128).optional(),
  ciphertext: z
    .string()
    .min(16)
    .max(Math.ceil((MAX_PRESENCE_SNAPSHOT_BYTES * 4) / 3) + 4)
    .regex(base64UrlPattern),
  updatedAt: z.number().int().nonnegative(),
});
export type BotPresenceSnapshotUpload = z.infer<typeof botPresenceSnapshotUploadSchema>;

export const botPresenceSnapshotResponseSchema: z.ZodObject<{
  environmentId: z.ZodString;
  snapshotSeq: z.ZodNumber;
  keyId: z.ZodNullable<z.ZodString>;
  ciphertext: z.ZodString;
  updatedAt: z.ZodNumber;
  queuedCount: z.ZodNumber;
  cloudState: z.ZodNullable<typeof cloudEnvironmentStateSchema>;
  quotaExhausted: z.ZodBoolean;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  snapshotSeq: z.number().int().positive(),
  keyId: z.string().nullable(),
  ciphertext: z.string(),
  updatedAt: z.number().int().nonnegative(),
  queuedCount: z.number().int().nonnegative(),
  cloudState: cloudEnvironmentStateSchema.nullable(),
  quotaExhausted: z.boolean(),
});
export type BotPresenceSnapshotResponse = z.infer<typeof botPresenceSnapshotResponseSchema>;

export const botReadSnapshotUploadSchema: z.ZodObject<{
  snapshotSeq: z.ZodNumber;
  contentHash: z.ZodString;
  ciphertext: z.ZodString;
  updatedAt: z.ZodNumber;
}> = z.object({
  snapshotSeq: z.number().int().positive(),
  contentHash: z.string().regex(sha256HexPattern),
  ciphertext: z
    .string()
    .min(16)
    .max(Math.ceil((MAX_READ_SNAPSHOT_BYTES * 4) / 3) + 4)
    .regex(base64UrlPattern),
  updatedAt: z.number().int().nonnegative(),
});
export type BotReadSnapshotUpload = z.infer<typeof botReadSnapshotUploadSchema>;

export const botReadSnapshotResponseSchema: z.ZodObject<{
  environmentId: z.ZodString;
  botId: z.ZodString;
  snapshotSeq: z.ZodNumber;
  contentHash: z.ZodString;
  ciphertext: z.ZodString;
  byteLength: z.ZodNumber;
  updatedAt: z.ZodNumber;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  botId: z.string().regex(botIdPattern),
  snapshotSeq: z.number().int().positive(),
  contentHash: z.string().regex(sha256HexPattern),
  ciphertext: z.string(),
  byteLength: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type BotReadSnapshotResponse = z.infer<typeof botReadSnapshotResponseSchema>;

export const archivePageRefSchema: z.ZodObject<{
  pageId: z.ZodString;
  fromSeq: z.ZodNumber;
  toSeq: z.ZodNumber;
  itemCount: z.ZodNumber;
  contentHash: z.ZodString;
}> = z.object({
  pageId: z.string().regex(archivePageIdPattern),
  fromSeq: z.number().int().positive(),
  toSeq: z.number().int().positive(),
  itemCount: z.number().int().positive(),
  contentHash: z.string().regex(sha256HexPattern),
});
export type ArchivePageRef = z.infer<typeof archivePageRefSchema>;

export const botReadArchivePageUploadSchema: z.ZodObject<{
  contentHash: z.ZodString;
  ciphertext: z.ZodString;
  updatedAt: z.ZodNumber;
}> = z.object({
  contentHash: z.string().regex(sha256HexPattern),
  ciphertext: z
    .string()
    .min(16)
    .max(Math.ceil((MAX_READ_SNAPSHOT_BYTES * 4) / 3) + 4)
    .regex(base64UrlPattern),
  updatedAt: z.number().int().nonnegative(),
});
export type BotReadArchivePageUpload = z.infer<typeof botReadArchivePageUploadSchema>;

export const botReadArchivePageResponseSchema: z.ZodObject<{
  environmentId: z.ZodString;
  botId: z.ZodString;
  pageId: z.ZodString;
  contentHash: z.ZodString;
  ciphertext: z.ZodString;
  byteLength: z.ZodNumber;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  botId: z.string().regex(botIdPattern),
  pageId: z.string().regex(archivePageIdPattern),
  contentHash: z.string().regex(sha256HexPattern),
  ciphertext: z.string(),
  byteLength: z.number().int().nonnegative(),
});
export type BotReadArchivePageResponse = z.infer<typeof botReadArchivePageResponseSchema>;

export const migrationStageUploadSchema: z.ZodObject<{
  contentHash: z.ZodString;
  ciphertext: z.ZodString;
}> = z.object({
  contentHash: z.string().regex(sha256HexPattern),
  ciphertext: z
    .string()
    .min(16)
    .max(Math.ceil((MAX_READ_SNAPSHOT_BYTES * 4) / 3) + 4)
    .regex(base64UrlPattern),
});
export type MigrationStageUpload = z.infer<typeof migrationStageUploadSchema>;

export const migrationStageResponseSchema: z.ZodObject<{
  migrationId: z.ZodString;
  contentHash: z.ZodString;
  ciphertext: z.ZodString;
  byteLength: z.ZodNumber;
}> = z.object({
  migrationId: z.string().regex(uuidPattern),
  contentHash: z.string().regex(sha256HexPattern),
  ciphertext: z.string(),
  byteLength: z.number().int().nonnegative(),
});
export type MigrationStageResponse = z.infer<typeof migrationStageResponseSchema>;

export const botMigrationSnapshotUploadSchema: z.ZodObject<{
  snapshotSeq: z.ZodNumber;
  contentHash: z.ZodString;
  ciphertext: z.ZodString;
  updatedAt: z.ZodNumber;
}> = z.object({
  snapshotSeq: z.number().int().positive(),
  contentHash: z.string().regex(sha256HexPattern),
  ciphertext: z
    .string()
    .min(16)
    .max(Math.ceil((MAX_READ_SNAPSHOT_BYTES * 4) / 3) + 4)
    .regex(base64UrlPattern),
  updatedAt: z.number().int().nonnegative(),
});
export type BotMigrationSnapshotUpload = z.infer<typeof botMigrationSnapshotUploadSchema>;

export const botMigrationSnapshotResponseSchema: z.ZodObject<{
  environmentId: z.ZodString;
  botId: z.ZodString;
  snapshotSeq: z.ZodNumber;
  contentHash: z.ZodString;
  ciphertext: z.ZodString;
  byteLength: z.ZodNumber;
  updatedAt: z.ZodNumber;
}> = z.object({
  environmentId: z.string().regex(uuidPattern),
  botId: z.string().regex(botIdPattern),
  snapshotSeq: z.number().int().positive(),
  contentHash: z.string().regex(sha256HexPattern),
  ciphertext: z.string(),
  byteLength: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type BotMigrationSnapshotResponse = z.infer<typeof botMigrationSnapshotResponseSchema>;

export const previewProxyRequestSchema: z.ZodObject<{
  requestId: z.ZodString;
  method: z.ZodEnum<{ GET: "GET"; HEAD: "HEAD" }>;
  path: z.ZodString;
  cookie: z.ZodOptional<z.ZodString>;
  accept: z.ZodOptional<z.ZodString>;
}> = z.object({
  requestId: z.string().min(1).max(128),
  method: z.enum(["GET", "HEAD"]),
  path: z.string().min(1).max(2048),
  cookie: z.string().max(8192).optional(),
  accept: z.string().max(1024).optional(),
});
export type PreviewProxyRequest = z.infer<typeof previewProxyRequestSchema>;

export const previewProxyResponseSchema: z.ZodObject<{
  requestId: z.ZodString;
  status: z.ZodNumber;
  headers: z.ZodRecord<z.ZodString, z.ZodString>;
  bodyBase64: z.ZodString;
}> = z.object({
  requestId: z.string().min(1).max(128),
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()),
  bodyBase64: z.string(),
});
export type PreviewProxyResponse = z.infer<typeof previewProxyResponseSchema>;

export {
  buildOAuthCallbackRedirect,
  OAUTH_CALLBACK_PATH,
  OAUTH_RETURN_TO_PARAM,
  type OAuthCallbackRedirectResult,
} from "./domain/oauth-redirect.ts";
export {
  botMigrationSnapshotPath,
  botPresenceSnapshotPath,
  botReadArchivePagePath,
  botReadSnapshotPath,
  CLOUD_ENVIRONMENTS_PATH,
  CLOUD_MIGRATIONS_PREFIX,
  CLOUD_PLAN_PATH,
  CLOUD_USAGE_PATH,
  cloudEnvironmentHeartbeatPath,
  cloudEnvironmentHibernatePath,
  cloudEnvironmentMigrationExportPath,
  cloudEnvironmentPath,
  cloudEnvironmentWakePath,
  environmentPreviewPath,
  environmentWebhookAckPath,
  environmentWebhookMailboxPath,
  isArchivePageId,
  isBotId,
  migrationStagePath,
  readBotMigrationSnapshotPath,
  readBotPresenceSnapshotPath,
  readBotReadArchivePagePath,
  readBotReadSnapshotPath,
  readCloudEnvironmentPath,
  readEnvironmentPreviewPath,
  readEnvironmentWebhookMailboxPath,
  readMigrationStagePath,
  readWebhookIngressToken,
  readWebhookRoutePath,
  WEBHOOK_INGRESS_PREFIX,
  WEBHOOK_ROUTES_PATH,
  webhookRoutePath,
  webhookRouteRepointPath,
  type CloudEnvironmentRoute,
  type EnvironmentWebhookMailboxRoute,
  type WebhookRouteAction,
} from "./domain/paths.ts";
export {
  decodeBase64Url,
  encodeBase64,
  encodeBase64Url,
  generateIngressKeyPair,
  INGRESS_PUBLIC_KEY_PATTERN,
  isIngressPublicKey,
  openWebhookPayload,
  sealedWebhookBoxSchema,
  sealWebhookPayload,
  sha256Hex,
  webhookPlaintextEnvelopeSchema,
  type IngressKeyPair,
  type SealedWebhookBox,
  type WebhookPlaintextEnvelope,
} from "./domain/sealed-box.ts";
export {
  botArchivePageAad,
  botMigrationBundleAad,
  botMigrationSnapshotAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
  decryptE2eJson,
  encryptE2eJson,
  generateSnapshotKey,
  SNAPSHOT_KEY_PATTERN,
  snapshotKeyMaterialSchema,
  type SnapshotKeyMaterial,
} from "./domain/snapshot-crypto.ts";

export type { SealedWebhookBox as SealedWebhookCiphertext };
