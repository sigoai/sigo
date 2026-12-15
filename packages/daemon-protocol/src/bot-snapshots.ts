export const HASH_MISMATCH_DOMAIN_CODE = "hash_mismatch";
export const DECRYPTION_FAILED_DOMAIN_CODE = "decryption_failed";
export const INVALID_BUNDLE_DOMAIN_CODE = "invalid_bundle";

export {
  BotSnapshotsService,
  ExportMigrationRequestSchema,
  ExportMigrationResponseSchema,
  GetSnapshotKeyRequestSchema,
  GetSnapshotKeyResponseSchema,
  ImportMigrationRequestSchema,
  ImportMigrationResponseSchema,
  PublishSnapshotsRequestSchema,
  PublishSnapshotsResponseSchema,
  RepointWebhookRouteTargetSchema,
  type ExportMigrationRequest as ProtoExportMigrationRequest,
  type ExportMigrationResponse as ProtoExportMigrationResponse,
  type GetSnapshotKeyRequest as ProtoGetSnapshotKeyRequest,
  type GetSnapshotKeyResponse as ProtoGetSnapshotKeyResponse,
  type ImportMigrationRequest as ProtoImportMigrationRequest,
  type ImportMigrationResponse as ProtoImportMigrationResponse,
  type PublishSnapshotsRequest as ProtoPublishSnapshotsRequest,
  type PublishSnapshotsResponse as ProtoPublishSnapshotsResponse,
  type RepointWebhookRouteTarget as ProtoRepointWebhookRouteTarget,
} from "./gen/index.ts";
