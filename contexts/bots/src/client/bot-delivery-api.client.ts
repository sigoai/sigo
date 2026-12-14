import { BOT_API_PATHS } from "../contract.ts";
import {
  botSnapshotKeyResponseSchema,
  exportBotMigrationResponseSchema,
  getProofDiffResponseSchema,
  importBotMigrationResponseSchema,
  listDeliveryProofsResponseSchema,
  openLivePreviewResponseSchema,
  publishBotSnapshotsResponseSchema,
  submitDeliveryProofResponseSchema,
  type BotSnapshotKeyResponse,
  type ExportBotMigrationRequest,
  type ExportBotMigrationResponse,
  type GetProofDiffRequest,
  type GetProofDiffResponse,
  type ImportBotMigrationRequest,
  type ImportBotMigrationResponse,
  type ListDeliveryProofsResponse,
  type OpenLivePreviewRequest,
  type OpenLivePreviewResponse,
  type PublishBotSnapshotsResponse,
  type SubmitDeliveryProofRequest,
  type SubmitDeliveryProofResponse,
} from "../contract.ts";
import type { BotApiTransport } from "./bot-api-transport.ts";

export async function submitDeliveryProof(
  transport: BotApiTransport,
  request: SubmitDeliveryProofRequest,
  signal?: AbortSignal,
): Promise<SubmitDeliveryProofResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.submitDelivery,
    {
      botId: request.botId,
      taskId: request.taskId,
      summary: request.summary,
      ...(request.runId !== undefined && { runId: request.runId }),
      ...(request.title !== undefined && { title: request.title }),
      ...(request.elapsedMs !== undefined && { elapsedMs: request.elapsedMs }),
      ...(request.criteria !== undefined && { criteria: request.criteria }),
      ...(request.checks !== undefined && { checks: request.checks }),
      ...(request.media !== undefined && { media: request.media }),
      ...(request.preview !== undefined && { preview: request.preview }),
      ...(request.files !== undefined && { files: request.files }),
      ...(request.additions !== undefined && { additions: request.additions }),
      ...(request.deletions !== undefined && { deletions: request.deletions }),
      ...(request.totalFiles !== undefined && { totalFiles: request.totalFiles }),
      ...(request.prUrl !== undefined && { prUrl: request.prUrl }),
      ...(request.prLabel !== undefined && { prLabel: request.prLabel }),
      ...(request.terminalRef !== undefined && { terminalRef: request.terminalRef }),
    },
    signal,
  );
  return submitDeliveryProofResponseSchema.parse(raw);
}

export async function listDeliveryProofs(
  transport: BotApiTransport,
  botId: string,
  taskId?: string,
  signal?: AbortSignal,
): Promise<ListDeliveryProofsResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.listProofs,
    {
      botId,
      ...(taskId !== undefined && { taskId }),
    },
    signal,
  );
  return listDeliveryProofsResponseSchema.parse(raw);
}

export async function getProofDiff(
  transport: BotApiTransport,
  request: GetProofDiffRequest,
  signal?: AbortSignal,
): Promise<GetProofDiffResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.getProofDiff,
    {
      botId: request.botId,
      proofId: request.proofId,
      ...(request.filePath !== undefined && { filePath: request.filePath }),
    },
    signal,
  );
  return getProofDiffResponseSchema.parse(raw);
}

export async function openLivePreview(
  transport: BotApiTransport,
  request: OpenLivePreviewRequest,
  signal?: AbortSignal,
): Promise<OpenLivePreviewResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.openPreview,
    {
      botId: request.botId,
      proofId: request.proofId,
      ...(request.wake !== undefined && { wake: request.wake }),
    },
    signal,
  );
  return openLivePreviewResponseSchema.parse(raw);
}

export async function wakeLivePreview(
  transport: BotApiTransport,
  botId: string,
  proofId: string,
  signal?: AbortSignal,
): Promise<OpenLivePreviewResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.wakePreview, { botId, proofId }, signal);
  return openLivePreviewResponseSchema.parse(raw);
}

/** Fetches the environment's E2E snapshot decryption key over the authenticated Host daemon channel. */
export async function getBotSnapshotKey(
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<BotSnapshotKeyResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.snapshotKey, {}, signal);
  return botSnapshotKeyResponseSchema.parse(raw);
}

/** Triggers an immediate encrypted snapshot flush (used before hibernation or in tests). */
export async function publishBotSnapshots(
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<PublishBotSnapshotsResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.publishSnapshots, {}, signal);
  return publishBotSnapshotsResponseSchema.parse(raw);
}

/** Exports a Bot into an E2E-encrypted migration bundle (checking/handling active tasks per policy). */
export async function exportBotMigration(
  transport: BotApiTransport,
  request: ExportBotMigrationRequest,
  signal?: AbortSignal,
): Promise<ExportBotMigrationResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.exportMigration,
    {
      botId: request.botId,
      targetEnvironmentId: request.targetEnvironmentId,
      targetRuntime: request.targetRuntime,
      ...(request.activeTaskMode !== undefined && { activeTaskMode: request.activeTaskMode }),
      ...(request.checkOnly !== undefined && { checkOnly: request.checkOnly }),
      ...(request.migrationId !== undefined && { migrationId: request.migrationId }),
      ...(request.encryptionKeyBase64Url !== undefined && {
        encryptionKeyBase64Url: request.encryptionKeyBase64Url,
      }),
    },
    signal,
  );
  return exportBotMigrationResponseSchema.parse(raw);
}

/** Imports an E2E-encrypted Bot migration bundle atomically into the destination environment. */
export async function importBotMigration(
  transport: BotApiTransport,
  request: ImportBotMigrationRequest,
  signal?: AbortSignal,
): Promise<ImportBotMigrationResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.importMigration,
    {
      migrationId: request.migrationId,
      botId: request.botId,
      sourceEnvironmentId: request.sourceEnvironmentId,
      targetRuntime: request.targetRuntime,
      ciphertext: request.ciphertext,
      contentHash: request.contentHash,
      keyBase64Url: request.keyBase64Url,
    },
    signal,
  );
  return importBotMigrationResponseSchema.parse(raw);
}
