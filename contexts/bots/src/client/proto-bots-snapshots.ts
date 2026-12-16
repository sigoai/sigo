import {
  BotSnapshotsService,
  type DaemonRpcClient,
  type ProtoExportMigrationResponse,
  type ProtoGetSnapshotKeyResponse,
  type ProtoImportMigrationResponse,
  type ProtoPublishSnapshotsResponse,
} from "@sigo/daemon-protocol";

import {
  BOT_API_PATHS,
  botSnapshotKeyResponseSchema,
  botTaskSchema,
  exportBotMigrationRequestSchema,
  exportBotMigrationResponseSchema,
  importBotMigrationRequestSchema,
  importBotMigrationResponseSchema,
  publishBotSnapshotsResponseSchema,
  type BotSnapshotKeyResponse,
  type ExportBotMigrationResponse,
  type ImportBotMigrationResponse,
  type PublishBotSnapshotsResponse,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeProtoBotSummary } from "./proto-bots-codec.ts";

/** Bot snapshot & migration paths served by `sigo.bots.v1.BotSnapshotsService` in `sigo-runtime`. */
export const PROTO_BOT_SNAPSHOT_PATHS: ReadonlySet<string> = new Set([
  BOT_API_PATHS.snapshotKey,
  BOT_API_PATHS.publishSnapshots,
  BOT_API_PATHS.exportMigration,
  BOT_API_PATHS.importMigration,
]);

export function decodeProtoGetSnapshotKeyResponse(
  proto: ProtoGetSnapshotKeyResponse,
): BotSnapshotKeyResponse {
  return botSnapshotKeyResponseSchema.parse({
    environmentId: proto.environmentId,
    keyId: proto.keyId,
    keyBase64Url: proto.keyBase64Url,
  });
}

export function decodeProtoPublishSnapshotsResponse(
  proto: ProtoPublishSnapshotsResponse,
): PublishBotSnapshotsResponse {
  return publishBotSnapshotsResponseSchema.parse({
    published: proto.published,
    presenceSeq: proto.hasPresenceSeq ? proto.presenceSeq : null,
    botsPublished: proto.botsPublished,
  });
}

export function decodeProtoExportMigrationResponse(
  proto: ProtoExportMigrationResponse,
): ExportBotMigrationResponse {
  if (proto.status === "active_tasks_running") {
    return exportBotMigrationResponseSchema.parse({
      status: "active_tasks_running",
      activeTasks: proto.activeTasksJson
        .filter((raw) => raw.trim().length > 0)
        .map((raw) => botTaskSchema.parse(JSON.parse(raw) as unknown)),
      pendingAcceptanceCount: proto.pendingAcceptanceCount,
    });
  }
  return exportBotMigrationResponseSchema.parse({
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
  });
}

export function decodeProtoImportMigrationResponse(
  proto: ProtoImportMigrationResponse,
): ImportBotMigrationResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return importBotMigrationResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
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
  });
}

/** Dispatch Bot snapshot & migration unary RPCs over `BotSnapshotsService`. */
export async function callProtoBotSnapshotRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ readonly matched: true; readonly result: unknown } | { readonly matched: false }> {
  const callOptions = signal ? { signal } : undefined;
  if (path === BOT_API_PATHS.snapshotKey) {
    const resp = await rpc.unary(BotSnapshotsService.method.getSnapshotKey, {}, callOptions);
    return { matched: true, result: decodeProtoGetSnapshotKeyResponse(resp) };
  }
  if (path === BOT_API_PATHS.publishSnapshots) {
    const resp = await rpc.unary(BotSnapshotsService.method.publishSnapshots, {}, callOptions);
    return { matched: true, result: decodeProtoPublishSnapshotsResponse(resp) };
  }
  if (path === BOT_API_PATHS.exportMigration) {
    const req = exportBotMigrationRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotSnapshotsService.method.exportMigration,
      {
        botId: req.botId,
        targetEnvironmentId: req.targetEnvironmentId,
        targetRuntime: req.targetRuntime,
        activeTaskMode: req.activeTaskMode ?? "",
        checkOnly: req.checkOnly ?? false,
        migrationId: req.migrationId ?? "",
        encryptionKeyBase64Url: req.encryptionKeyBase64Url ?? "",
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoExportMigrationResponse(resp) };
  }
  if (path === BOT_API_PATHS.importMigration) {
    const req = importBotMigrationRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotSnapshotsService.method.importMigration,
      {
        migrationId: req.migrationId,
        botId: req.botId,
        sourceEnvironmentId: req.sourceEnvironmentId,
        targetRuntime: req.targetRuntime,
        ciphertext: req.ciphertext,
        contentHash: req.contentHash,
        keyBase64Url: req.keyBase64Url,
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoImportMigrationResponse(resp) };
  }
  return { matched: false };
}
