import { z } from "zod";

import {
  archivePageIdPattern,
  base64UrlPattern,
  botIdPattern,
  cloudEnvironmentStateSchema,
  MAX_PRESENCE_SNAPSHOT_BYTES,
  MAX_READ_SNAPSHOT_BYTES,
  sha256HexPattern,
  uuidPattern,
} from "./core.ts";

export const botPresenceSnapshotUploadSchema: z.ZodObject<{
  snapshotSeq: z.ZodNumber;
  keyId: z.ZodOptional<z.ZodString>;
  readTokenHash: z.ZodOptional<z.ZodString>;
  ciphertext: z.ZodString;
  updatedAt: z.ZodNumber;
}> = z.object({
  snapshotSeq: z.number().int().positive(),
  keyId: z.string().min(1).max(128).optional(),
  /** SHA-256 of the `snapshotReadToken` that reading requires from now on. */
  readTokenHash: z.string().regex(sha256HexPattern).optional(),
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
