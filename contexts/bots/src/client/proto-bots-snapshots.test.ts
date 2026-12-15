import { describe, expect, it } from "vitest";

import { BOT_API_PATHS } from "../contract.ts";
import {
  decodeProtoExportMigrationResponse,
  decodeProtoGetSnapshotKeyResponse,
  decodeProtoImportMigrationResponse,
  decodeProtoPublishSnapshotsResponse,
  PROTO_BOT_SNAPSHOT_PATHS,
} from "./proto-bots-snapshots.ts";

describe("proto-bots-snapshots codecs", () => {
  it("registers all four snapshot and migration paths", () => {
    expect(PROTO_BOT_SNAPSHOT_PATHS.has(BOT_API_PATHS.snapshotKey)).toBe(true);
    expect(PROTO_BOT_SNAPSHOT_PATHS.has(BOT_API_PATHS.publishSnapshots)).toBe(true);
    expect(PROTO_BOT_SNAPSHOT_PATHS.has(BOT_API_PATHS.exportMigration)).toBe(true);
    expect(PROTO_BOT_SNAPSHOT_PATHS.has(BOT_API_PATHS.importMigration)).toBe(true);
  });

  it("decodes snapshot key and publish responses", () => {
    const key = decodeProtoGetSnapshotKeyResponse({
      $typeName: "sigo.bots.v1.GetSnapshotKeyResponse",
      environmentId: "env-1",
      keyId: "skey_abc123",
      keyBase64Url: "A".repeat(43),
    });
    expect(key).toEqual({
      environmentId: "env-1",
      keyId: "skey_abc123",
      keyBase64Url: "A".repeat(43),
    });

    const pub = decodeProtoPublishSnapshotsResponse({
      $typeName: "sigo.bots.v1.PublishSnapshotsResponse",
      published: true,
      hasPresenceSeq: true,
      presenceSeq: 42,
      botsPublished: 2,
    });
    expect(pub).toEqual({ published: true, presenceSeq: 42, botsPublished: 2 });

    const unlinkedPub = decodeProtoPublishSnapshotsResponse({
      $typeName: "sigo.bots.v1.PublishSnapshotsResponse",
      published: false,
      hasPresenceSeq: false,
      presenceSeq: 0,
      botsPublished: 0,
    });
    expect(unlinkedPub).toEqual({ published: false, presenceSeq: null, botsPublished: 0 });
  });

  it("decodes ready and active_tasks_running export migration responses", () => {
    const ready = decodeProtoExportMigrationResponse({
      $typeName: "sigo.bots.v1.ExportMigrationResponse",
      status: "ready",
      activeTasksJson: [],
      pendingAcceptanceCount: 0,
      migrationId: "11111111-1111-4111-8111-111111111111",
      botId: "bot_abc123",
      sourceEnvironmentId: "env-a",
      sourceEnvironmentName: "MacBook Pro",
      ciphertext: "ciphertext-payload-12345",
      contentHash: "a".repeat(64),
      keyBase64Url: "B".repeat(43),
      interruptedTaskIds: ["task_1"],
      pendingAcceptancePreservedCount: 1,
    });
    expect(ready).toMatchObject({
      status: "ready",
      interruptedTaskIds: ["task_1"],
      pendingAcceptancePreservedCount: 1,
    });

    const blocked = decodeProtoExportMigrationResponse({
      $typeName: "sigo.bots.v1.ExportMigrationResponse",
      status: "active_tasks_running",
      activeTasksJson: [
        JSON.stringify({
          id: "task_1",
          botId: "bot_abc123",
          number: 1,
          title: "Deploy fix",
          source: "conversation",
          status: "in_progress",
          acceptanceCriteria: [],
          attemptCount: 1,
          retryCount: 0,
          maxRetries: 2,
          read: false,
          createdAt: 1000,
          updatedAt: 2000,
        }),
      ],
      pendingAcceptanceCount: 1,
      migrationId: "",
      botId: "",
      sourceEnvironmentId: "",
      sourceEnvironmentName: "",
      ciphertext: "",
      contentHash: "",
      keyBase64Url: "",
      interruptedTaskIds: [],
      pendingAcceptancePreservedCount: 0,
    });
    expect(blocked).toMatchObject({
      status: "active_tasks_running",
      pendingAcceptanceCount: 1,
    });
    expect(blocked.status === "active_tasks_running" ? blocked.activeTasks : []).toHaveLength(1);
  });

  it("decodes import migration responses", () => {
    const imported = decodeProtoImportMigrationResponse({
      $typeName: "sigo.bots.v1.ImportMigrationResponse",
      bot: {
        $typeName: "sigo.bots.v1.BotSummary",
        id: "bot_abc123",
        environmentId: "env-b",
        name: "Iris",
        preset: "blank",
        avatar: { $typeName: "sigo.bots.v1.BotAvatar", seed: 1, tone: 1 },
        responsibility: "",
        runtime: "cloud",
        agentDriver: "claude-code",
        status: "active",
        createdAt: 1000,
        updatedAt: 2000,
        lastActivityAt: 2000,
        lastMessagePreview: "Migrated",
        lastMessageSeq: 3,
        readSeq: 2,
        unread: true,
        needsYouCount: 0,
        inProgressCount: 0,
        hasPausedAt: false,
        pausedAt: 0,
        soulUpdatedAt: 1000,
        soulUpdatedBy: "user",
        memoryUpdatedAt: 1000,
        memoryUpdatedBy: "user",
        memoryNoteCount: 1,
        autonomyLevel: "routine_questions",
        guardrails: [],
      },
      webhookRoutesToRepoint: [
        {
          $typeName: "sigo.bots.v1.RepointWebhookRouteTarget",
          routeId: "route-1",
          routineId: "rtn_1",
          botId: "bot_abc123",
          targetEnvironmentId: "env-b",
          targetIngressPublicKey: "C".repeat(43),
        },
      ],
      importedSkillsCount: 0,
      importedRoutinesCount: 1,
      importedTasksCount: 2,
    });
    expect(imported.bot.runtime).toBe("cloud");
    expect(imported.webhookRoutesToRepoint).toHaveLength(1);
    expect(imported.importedRoutinesCount).toBe(1);
    expect(imported.importedTasksCount).toBe(2);
  });
});
