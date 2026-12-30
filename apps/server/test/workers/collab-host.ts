import { workspaceFileArchive } from "../../src/workspace-files.ts";
export { WorkspaceGrants } from "../../src/api.ts";
import { formatCollabRoomObjectName, type CollabRoomMetricEvent } from "@sigo/collab/schema";
import { createWorkspaceDocumentsModule } from "@sigo/documents/server";
import type { NamespaceMigrationSet } from "@sigo/sqlite-store";
import {
  createProjectsWorkspaceModule,
  WorkspaceStoreError,
  type WorkspaceContentModule,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  CollabRoom as BaseServerCollabRoom,
  WorkspaceStore as BaseServerWorkspaceStore,
  handleApiRequest,
  sweepApi,
  type ApiEnv,
  type RelayControlPort,
} from "../../src/api.ts";
import { createCollabRoomsWorkspaceModule } from "../../src/collab-rooms-module.ts";
import type { WorkspaceStoreBindings } from "../../src/workspace-store.ts";

export { CloudEnvironmentDO, ExplainerStore } from "../../src/api.ts";

// Test-only Worker entry for Seam 1 CollabRoom tests: runs the real `CollabRoom` and `WorkspaceStore`
// classes with a short revision idle alarm (800 ms instead of 5 min) and a test entity host module
// exercising `WorkspaceEntityBodyAdapter` (create with/without markdown seed, delete, restore, purge,
// and markdown snapshot broadcast) without touching `contexts/tasks`. Never deployed.

const TEST_TASKS_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "collab-test-tasks",
  prefix: "ctask_",
  migrations: [
    {
      version: 1,
      name: "create_collab_test_tasks",
      sql: `
        CREATE TABLE ctask_items (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description_markdown TEXT NOT NULL,
          seed_markdown TEXT,
          deleted_at INTEGER
        );
      `,
    },
  ],
};

const createInputSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  seedMarkdown: z.string().nullable().optional(),
});
const idInputSchema = z.object({ id: z.string().min(1) });
const rowSchema = z.object({
  id: z.string(),
  title: z.string(),
  description_markdown: z.string(),
  seed_markdown: z.string().nullable(),
  deleted_at: z.number().int().nullable(),
});

function createCollabTestTaskModule(): WorkspaceContentModule {
  return {
    name: "collab-test-tasks",
    syncContract: {
      collections: {
        collab_test_tasks: z.object({
          id: z.string(),
          title: z.string(),
          descriptionMarkdown: z.string(),
        }),
      },
      mutations: {},
    },
    migrations: TEST_TASKS_MIGRATIONS,
    mutations: {
      "collab_test.emit_unreadable": (ctx, raw) => {
        const { id } = idInputSchema.parse(raw);
        ctx.emitChange({
          collection: "collab_test_tasks",
          op: "upsert",
          entityId: id,
          payload: { id },
        });
        return null;
      },
      "collab_test.create": (ctx, raw) => {
        const parsed = createInputSchema.safeParse(raw);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid test task create payload.");
        }
        const seedMarkdown = parsed.data.seedMarkdown ?? null;
        const descriptionMarkdown = seedMarkdown ?? "";
        ctx.tx.run(
          `INSERT INTO ctask_items (id, title, description_markdown, seed_markdown, deleted_at)
           VALUES (?, ?, ?, ?, NULL)`,
          parsed.data.id,
          parsed.data.title,
          descriptionMarkdown,
          seedMarkdown,
        );
        const item = {
          id: parsed.data.id,
          title: parsed.data.title,
          descriptionMarkdown,
        };
        ctx.emitChange({
          collection: "collab_test_tasks",
          op: "upsert",
          entityId: parsed.data.id,
          payload: item,
        });
        return { task: item };
      },
      "collab_test.delete": (ctx, raw) => {
        const parsed = idInputSchema.safeParse(raw);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid test task delete payload.");
        }
        ctx.tx.run("UPDATE ctask_items SET deleted_at = ? WHERE id = ?", ctx.now, parsed.data.id);
        ctx.emitLifecycleEvent({
          kind: "entity_deleted",
          workspaceId: ctx.workspaceId,
          entityType: "task",
          entityId: parsed.data.id,
          actorAccountId: ctx.actorAccountId,
          now: ctx.now,
        });
        return { deleted: true };
      },
      "collab_test.restore": (ctx, raw) => {
        const parsed = idInputSchema.safeParse(raw);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid test task restore payload.");
        }
        ctx.tx.run("UPDATE ctask_items SET deleted_at = NULL WHERE id = ?", parsed.data.id);
        ctx.emitLifecycleEvent({
          kind: "entity_restored",
          workspaceId: ctx.workspaceId,
          entityType: "task",
          entityId: parsed.data.id,
          actorAccountId: ctx.actorAccountId,
          now: ctx.now,
        });
        return { restored: true };
      },
      "collab_test.purge": (ctx, raw) => {
        const parsed = idInputSchema.safeParse(raw);
        if (!parsed.success) {
          throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid test task purge payload.");
        }
        ctx.tx.run("DELETE FROM ctask_items WHERE id = ?", parsed.data.id);
        ctx.emitLifecycleEvent({
          kind: "entity_purged",
          workspaceId: ctx.workspaceId,
          entityType: "task",
          entityId: parsed.data.id,
          actorAccountId: ctx.actorAccountId,
          now: ctx.now,
        });
        return { purged: true };
      },
    },
    readSnapshot: (tx) => {
      const rows = tx
        .all(
          "SELECT id, title, description_markdown, seed_markdown, deleted_at FROM ctask_items WHERE deleted_at IS NULL",
        )
        .map((raw) => {
          const r = rowSchema.parse(raw);
          return {
            id: r.id,
            title: r.title,
            descriptionMarkdown: r.description_markdown,
          };
        });
      return [{ collection: "collab_test_tasks", items: rows }];
    },
    bodyAdapters: [
      {
        entityType: "task",
        getBodyState(tx, entityId) {
          const raw = tx.get(
            "SELECT id, title, description_markdown, seed_markdown, deleted_at FROM ctask_items WHERE id = ?",
            entityId,
          );
          if (!raw) {
            return { exists: false, deleted: false, seedMarkdown: null };
          }
          const row = rowSchema.parse(raw);
          return {
            exists: true,
            deleted: row.deleted_at !== null,
            seedMarkdown: row.seed_markdown,
          };
        },
        applyBodyMarkdownSnapshot(ctx, input) {
          const raw = ctx.tx.get(
            "SELECT id, title, description_markdown, seed_markdown, deleted_at FROM ctask_items WHERE id = ?",
            input.entityId,
          );
          if (!raw) return;
          const row = rowSchema.parse(raw);
          ctx.tx.run(
            "UPDATE ctask_items SET description_markdown = ? WHERE id = ?",
            input.markdown,
            input.entityId,
          );
          ctx.emitChange({
            collection: "collab_test_tasks",
            op: "upsert",
            entityId: input.entityId,
            payload: {
              id: row.id,
              title: row.title,
              descriptionMarkdown: input.markdown,
            },
          });
        },
      },
    ],
  };
}

export class WorkspaceStore extends BaseServerWorkspaceStore {
  private loseRestore = false;

  loseNextRestore(): void {
    this.loseRestore = true;
  }

  override async notifyWorkspaceRestored(
    ...args: Parameters<BaseServerWorkspaceStore["notifyWorkspaceRestored"]>
  ): Promise<void> {
    if (this.loseRestore) {
      this.loseRestore = false;
      return;
    }
    await super.notifyWorkspaceRestored(...args);
  }

  private failAnchorWrite = false;
  private anchorWriteAttempts = 0;

  failNextAnchorWrite(): void {
    this.failAnchorWrite = true;
  }

  anchorWrites(): number {
    return this.anchorWriteAttempts;
  }

  override async writeDocumentCommentAnchors(
    ...args: Parameters<BaseServerWorkspaceStore["writeDocumentCommentAnchors"]>
  ): Promise<void> {
    this.anchorWriteAttempts++;
    if (this.failAnchorWrite) {
      this.failAnchorWrite = false;
      throw new Error("Planned anchor write failure.");
    }
    await super.writeDocumentCommentAnchors(...args);
  }

  private clockOffsetMs = 0;
  private fixedTime?: number;

  async tick(now: number): Promise<void> {
    this.fixedTime = now;
    await this.alarm();
  }

  nextSweep(): number | null {
    const row = this.store.get(
      "SELECT scheduled_at FROM ws_alarms WHERE owner='collab:revision-sweep'",
    );
    return row ? z.number().parse(row.scheduled_at) : null;
  }

  protected override now(): number {
    return this.fixedTime ?? super.now() + this.clockOffsetMs;
  }

  async advanceAlarm(ms: number): Promise<void> {
    this.clockOffsetMs += ms;
    await this.alarm();
  }

  protected override contentModules(
    env: WorkspaceStoreBindings,
  ): readonly WorkspaceContentModule[] {
    if ("TEST_DOCUMENT_COMMENTS" in env) return super.contentModules(env);
    return [
      createCollabTestTaskModule(),
      createWorkspaceDocumentsModule(),
      createProjectsWorkspaceModule(),
      ...(env.COLLAB_ROOM
        ? [
            createCollabRoomsWorkspaceModule({
              collabRooms: env.COLLAB_ROOM,
              cloudStorage: env.CLOUD_STORAGE,
              archive: workspaceFileArchive(env),
            }),
          ]
        : []),
    ];
  }
}

export class CollabRoom extends BaseServerCollabRoom {
  private fixedTime?: number;

  protected override now(): number {
    return this.fixedTime ?? super.now();
  }

  async tick(now: number): Promise<void> {
    this.fixedTime = now;
    await this.onAlarm();
  }

  private lifecycleRpcCount = 0;
  private pendingPurgeFailure = false;
  private snapshotPause: Promise<void> | undefined;
  private releaseSnapshotPause: (() => void) | undefined;
  private readonly recordedMetrics: CollabRoomMetricEvent[] = [];

  private settledCount = 0;
  settles(): number {
    return this.settledCount;
  }

  pauseNextSnapshot(): void {
    this.snapshotPause = new Promise<void>((resolve) => {
      this.releaseSnapshotPause = resolve;
    });
  }

  resumeSnapshot(): void {
    this.releaseSnapshotPause?.();
    this.releaseSnapshotPause = undefined;
    this.snapshotPause = undefined;
  }

  protected override async writeMarkdownSnapshot(
    ...args: Parameters<BaseServerCollabRoom["writeMarkdownSnapshot"]>
  ): Promise<void> {
    const pause = this.snapshotPause;
    await super.writeMarkdownSnapshot(...args);
    await pause;
    this.settledCount++;
  }

  failNextPurge(): void {
    this.pendingPurgeFailure = true;
  }

  override async purgeStorage(): Promise<void> {
    if (this.pendingPurgeFailure) {
      this.pendingPurgeFailure = false;
      throw new Error("Planned room purge failure.");
    }
    await super.purgeStorage();
  }

  protected override snapshotDebounceMs(): number {
    return 150;
  }

  protected override revisionIdleMs(): number {
    return this.fixedTime === undefined ? 800 : super.revisionIdleMs();
  }

  async forceCompaction(): Promise<boolean> {
    await this.__unsafe_ensureInitialized();
    return this.compactGenerationIfNeeded(Date.now(), true);
  }

  protected override compactionIdleMs(): number {
    return 1_000;
  }

  protected override reportRoomMetrics(event: CollabRoomMetricEvent): void {
    this.recordedMetrics.push(event);
    super.reportRoomMetrics(event);
  }

  getRecordedMetrics(): readonly CollabRoomMetricEvent[] {
    return this.recordedMetrics;
  }

  override async disconnectMember(accountId: string, reason: string): Promise<number> {
    this.lifecycleRpcCount += 1;
    return super.disconnectMember(accountId, reason);
  }

  override async updateMemberRole(
    accountId: string,
    nextRole: "owner" | "member" | "guest",
  ): Promise<number> {
    this.lifecycleRpcCount += 1;
    return super.updateMemberRole(accountId, nextRole);
  }

  override async closeAllConnections(reason: string): Promise<number> {
    this.lifecycleRpcCount += 1;
    return super.closeAllConnections(reason);
  }

  getLifecycleRpcCount(): number {
    return this.lifecycleRpcCount;
  }

  async seedLegacySnapshot(state: Uint8Array): Promise<void> {
    await this.hasPersistedState();
    this.ctx.storage.sql.exec("DELETE FROM collab_update_log");
    this.ctx.storage.sql.exec("DELETE FROM collab_meta");
    this.ctx.storage.sql.exec("INSERT INTO collab_meta (key, value) VALUES ('seeded', '1')");
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO collab_snapshot (id, state, compacted_seq, updated_at) VALUES (1, ?, 1, 1000)",
      state,
    );
  }

  inspectMigrationState(): { schemaVersion: string | null; migrationLogCount: number } {
    const versionRows = this.ctx.storage.sql
      .exec("SELECT value FROM collab_meta WHERE key = 'schema_version'")
      .toArray();
    const first = versionRows[0] as { value?: unknown } | undefined;
    const countRows = this.ctx.storage.sql
      .exec("SELECT COUNT(*) AS cnt FROM collab_update_log WHERE actor_account_id IS NULL")
      .toArray();
    const countRow = countRows[0] as { cnt?: unknown } | undefined;
    return {
      schemaVersion: typeof first?.value === "string" ? first.value : null,
      migrationLogCount: typeof countRow?.cnt === "number" ? countRow.cnt : 0,
    };
  }
}

const observedDoLookups = {
  workspaceStore: new Set<string>(),
  collabRoom: new Set<string>(),
};

interface Env extends ApiEnv {
  RELAY_CONTROL: RelayControlPort;
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    if (url.pathname === "/__test/tick" && request.method === "POST") {
      const workspaceId = z.string().parse(url.searchParams.get("workspaceId"));
      const roomId = z.string().parse(url.searchParams.get("roomId"));
      const now = z.coerce.number().int().positive().parse(url.searchParams.get("now"));
      const room = env.COLLAB_ROOM.getByName(
        formatCollabRoomObjectName(workspaceId, roomId),
      ) as unknown as { tick(now: number): Promise<void> };
      const workspace = env.WORKSPACE_STORE.getByName(workspaceId) as unknown as {
        tick(now: number): Promise<void>;
        nextSweep(): Promise<number | null>;
      };
      await workspace.tick(now);
      await room.tick(now);
      return Response.json({ nextSweep: await workspace.nextSweep() });
    }
    if (url.pathname === "/__test/advance-alarm" && request.method === "POST") {
      const workspaceId = url.searchParams.get("workspaceId");
      const ms = Number(url.searchParams.get("ms"));
      if (!workspaceId || !Number.isSafeInteger(ms) || ms <= 0) {
        return Response.json({ error: "missing_params" }, { status: 400 });
      }
      await (
        env.WORKSPACE_STORE.getByName(workspaceId) as unknown as {
          advanceAlarm(ms: number): Promise<void>;
        }
      ).advanceAlarm(ms);
      return Response.json({ advanced: true });
    }
    if (url.pathname === "/__test/fail-next-room-purge" && request.method === "POST") {
      const workspaceId = url.searchParams.get("workspaceId");
      const roomId = url.searchParams.get("roomId");
      if (!workspaceId || !roomId) {
        return Response.json({ error: "missing_params" }, { status: 400 });
      }
      await (
        env.COLLAB_ROOM.getByName(formatCollabRoomObjectName(workspaceId, roomId)) as unknown as {
          failNextPurge(): Promise<void>;
        }
      ).failNextPurge();
      return Response.json({ scheduled: true });
    }
    if (url.pathname === "/__test/room-has-state") {
      const workspaceId = url.searchParams.get("workspaceId");
      const roomId = url.searchParams.get("roomId");
      if (!workspaceId || !roomId) {
        return Response.json({ error: "missing_params" }, { status: 400 });
      }
      const hasState = await env.COLLAB_ROOM.getByName(
        formatCollabRoomObjectName(workspaceId, roomId),
      ).hasPersistedState();
      return Response.json({ hasState });
    }
    if (url.pathname === "/__test/room-stats") {
      const workspaceId = url.searchParams.get("workspaceId");
      const roomId = url.searchParams.get("roomId");
      if (!workspaceId || !roomId) {
        return Response.json({ error: "missing_params" }, { status: 400 });
      }
      const stats = await env.COLLAB_ROOM.getByName(
        formatCollabRoomObjectName(workspaceId, roomId),
      ).getRoomStats();
      return Response.json(stats);
    }
    if (url.pathname === "/__test/room-metrics") {
      const workspaceId = url.searchParams.get("workspaceId");
      const roomId = url.searchParams.get("roomId");
      if (!workspaceId || !roomId) {
        return Response.json({ error: "missing_params" }, { status: 400 });
      }
      const metrics = await (
        env.COLLAB_ROOM.getByName(formatCollabRoomObjectName(workspaceId, roomId)) as unknown as {
          getRecordedMetrics(): Promise<readonly CollabRoomMetricEvent[]>;
        }
      ).getRecordedMetrics();
      return Response.json({ metrics });
    }
    if (url.pathname === "/__test/room-rpc-count") {
      const workspaceId = url.searchParams.get("workspaceId");
      const roomId = url.searchParams.get("roomId");
      if (!workspaceId || !roomId) {
        return Response.json({ error: "missing_params" }, { status: 400 });
      }
      const count = await (
        env.COLLAB_ROOM.getByName(formatCollabRoomObjectName(workspaceId, roomId)) as unknown as {
          getLifecycleRpcCount(): Promise<number>;
        }
      ).getLifecycleRpcCount();
      return Response.json({ count });
    }
    if (url.pathname === "/__test/seed-legacy-room" && request.method === "POST") {
      const workspaceId = url.searchParams.get("workspaceId");
      const roomId = url.searchParams.get("roomId");
      if (!workspaceId || !roomId) {
        return Response.json({ error: "missing_params" }, { status: 400 });
      }
      const base64 = await request.text();
      const binary = atob(base64);
      const state = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        state[i] = binary.charCodeAt(i);
      }
      await (
        env.COLLAB_ROOM.getByName(formatCollabRoomObjectName(workspaceId, roomId)) as unknown as {
          seedLegacySnapshot(bytes: Uint8Array): Promise<void>;
        }
      ).seedLegacySnapshot(state);
      return Response.json({ seeded: true });
    }
    if (url.pathname === "/__test/inspect-room-migration") {
      const workspaceId = url.searchParams.get("workspaceId");
      const roomId = url.searchParams.get("roomId");
      if (!workspaceId || !roomId) {
        return Response.json({ error: "missing_params" }, { status: 400 });
      }
      const info = await (
        env.COLLAB_ROOM.getByName(formatCollabRoomObjectName(workspaceId, roomId)) as unknown as {
          inspectMigrationState(): Promise<{
            schemaVersion: string | null;
            migrationLogCount: number;
          }>;
        }
      ).inspectMigrationState();
      return Response.json(info);
    }
    if (url.pathname === "/__test/list-rooms") {
      const workspaceId = url.searchParams.get("workspaceId");
      const openOnly = url.searchParams.get("openOnly") === "1";
      if (!workspaceId) return Response.json({ error: "missing_workspace" }, { status: 400 });
      const rooms = await env.WORKSPACE_STORE.getByName(workspaceId).listRooms(
        openOnly ? { openOnly: true } : undefined,
      );
      return Response.json({ rooms });
    }
    if (url.pathname === "/__test/do-lookups") {
      return Response.json({
        workspaceStore: [...observedDoLookups.workspaceStore],
        collabRoom: [...observedDoLookups.collabRoom],
      });
    }
    if (url.pathname === "/__test/lose-restore" && request.method === "POST") {
      const workspaceId = url.searchParams.get("workspaceId");
      if (!workspaceId) return Response.json({ error: "missing_workspace" }, { status: 400 });
      await (
        env.WORKSPACE_STORE.getByName(workspaceId) as unknown as {
          loseNextRestore(): Promise<void>;
        }
      ).loseNextRestore();
      return Response.json({ scheduled: true });
    }
    if (url.pathname === "/__test/replay-roster" && request.method === "POST") {
      const workspaceId = url.searchParams.get("workspaceId");
      if (!workspaceId) return Response.json({ error: "missing_workspace" }, { status: 400 });
      try {
        await env.WORKSPACE_STORE.getByName(workspaceId).initWorkspace({
          workspaceId,
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner", role: "owner" }],
        });
      } catch {
        return Response.json({ accepted: false }, { status: 409 });
      }
      return Response.json({ accepted: true });
    }

    const trackedEnv: ApiEnv = {
      ...env,
      WORKSPACE_STORE: new Proxy(env.WORKSPACE_STORE, {
        get(target, prop, receiver) {
          if (prop === "getByName") {
            return (name: string) => {
              observedDoLookups.workspaceStore.add(name);
              return target.getByName(name);
            };
          }
          const value: unknown = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
      COLLAB_ROOM: new Proxy(env.COLLAB_ROOM, {
        get(target, prop, receiver) {
          if (prop === "getByName") {
            return (name: string) => {
              observedDoLookups.collabRoom.add(name);
              return target.getByName(name);
            };
          }
          const value: unknown = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    };

    return handleApiRequest(request, trackedEnv, env.RELAY_CONTROL, {
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(_controller, env, context) {
    context.waitUntil(sweepApi(env));
  },
} satisfies ExportedHandler<Env>;
