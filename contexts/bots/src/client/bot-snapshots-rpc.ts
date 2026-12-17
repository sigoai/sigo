import {
  BotSnapshotsService,
  type DaemonRpcClient,
  type ExportMigrationResponse,
  type GetSnapshotKeyResponse,
  type ImportMigrationResponse,
  type PublishSnapshotsResponse,
} from "@sigo/daemon-protocol";

import {
  botTaskSchema,
  type BotSnapshotKeyResponse,
  type ExportBotMigrationResponse,
  type ImportBotMigrationResponse,
  type PublishBotSnapshotsResponse,
  type ExportBotMigrationRequest,
  type ImportBotMigrationRequest,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeBotSummary } from "./bots-codec.ts";

export function decodeGetSnapshotKeyResponse(
  proto: GetSnapshotKeyResponse,
): BotSnapshotKeyResponse {
  return {
    environmentId: proto.environmentId,
    keyId: proto.keyId,
    keyBase64Url: proto.keyBase64Url,
  };
}

export function decodePublishSnapshotsResponse(
  proto: PublishSnapshotsResponse,
): PublishBotSnapshotsResponse {
  return {
    published: proto.published,
    presenceSeq: proto.hasPresenceSeq ? proto.presenceSeq : null,
    botsPublished: proto.botsPublished,
  };
}

export function decodeExportMigrationResponse(
  proto: ExportMigrationResponse,
): ExportBotMigrationResponse {
  if (proto.status === "active_tasks_running") {
    return {
      status: "active_tasks_running",
      activeTasks: proto.activeTasksJson
        .filter((raw) => raw.trim().length > 0)
        .map((raw) => botTaskSchema.parse(JSON.parse(raw) as unknown)),
      pendingAcceptanceCount: proto.pendingAcceptanceCount,
    };
  }
  return {
    status: "ready",
    migrationId: proto.migrationId,
    botId: proto.botId,
    sourceEnvironmentId: proto.sourceEnvironmentId,
    sourceEnvironmentName: proto.sourceEnvironmentName,
    ciphertext: proto.ciphertext,
    contentHash: proto.contentHash,
    keyBase64Url: proto.keyBase64Url,
    interruptedTaskIds: [...proto.interruptedTaskIds],
    pendingAcceptancePreservedCount: proto.pendingAcceptancePreservedCount,
  };
}

export function decodeImportMigrationResponse(
  proto: ImportMigrationResponse,
): ImportBotMigrationResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
    webhookRoutesToRepoint: proto.webhookRoutesToRepoint.map((item) => ({
      routeId: item.routeId,
      routineId: item.routineId,
      botId: item.botId,
      targetEnvironmentId: item.targetEnvironmentId,
      targetIngressPublicKey: item.targetIngressPublicKey,
    })),
    importedSkillsCount: proto.importedSkillsCount,
    importedRoutinesCount: proto.importedRoutinesCount,
    importedTasksCount: proto.importedTasksCount,
  };
}

/** The Environment's E2E key for Bot snapshots. */
export async function getBotSnapshotKey(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<BotSnapshotKeyResponse> {
  const reply = await rpc.unary(
    BotSnapshotsService.method.getSnapshotKey,
    {},
    signal && { signal },
  );
  return decodeGetSnapshotKeyResponse(reply);
}

/** Publish encrypted snapshots now (before hibernation, or in tests). */
export async function publishBotSnapshots(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<PublishBotSnapshotsResponse> {
  const reply = await rpc.unary(
    BotSnapshotsService.method.publishSnapshots,
    {},
    signal && { signal },
  );
  return decodePublishSnapshotsResponse(reply);
}

/** Export a Bot as an E2E-encrypted migration bundle; active tasks follow the requested policy. */
export async function exportBotMigration(
  rpc: DaemonRpcClient,
  request: ExportBotMigrationRequest,
  signal?: AbortSignal,
): Promise<ExportBotMigrationResponse> {
  const reply = await rpc.unary(
    BotSnapshotsService.method.exportMigration,
    {
      botId: request.botId,
      targetEnvironmentId: request.targetEnvironmentId,
      targetRuntime: request.targetRuntime,
      activeTaskMode: request.activeTaskMode ?? "",
      checkOnly: request.checkOnly ?? false,
      migrationId: request.migrationId ?? "",
      encryptionKeyBase64Url: request.encryptionKeyBase64Url ?? "",
    },
    signal && { signal },
  );
  return decodeExportMigrationResponse(reply);
}

/** Import a migration bundle into this Environment in one transaction. */
export async function importBotMigration(
  rpc: DaemonRpcClient,
  request: ImportBotMigrationRequest,
  signal?: AbortSignal,
): Promise<ImportBotMigrationResponse> {
  const reply = await rpc.unary(
    BotSnapshotsService.method.importMigration,
    {
      migrationId: request.migrationId,
      botId: request.botId,
      sourceEnvironmentId: request.sourceEnvironmentId,
      targetRuntime: request.targetRuntime,
      ciphertext: request.ciphertext,
      contentHash: request.contentHash,
      keyBase64Url: request.keyBase64Url,
    },
    signal && { signal },
  );
  return decodeImportMigrationResponse(reply);
}
