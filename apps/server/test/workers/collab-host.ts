import { formatCollabRoomObjectName } from "@sigo/collab/schema";
import type { NamespaceMigrationSet } from "@sigo/sqlite-store";
import { WorkspaceStoreError, type WorkspaceContentModule } from "@sigo/workspaces/server";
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

export { CloudEnvironmentDO } from "../../src/api.ts";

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
    migrations: TEST_TASKS_MIGRATIONS,
    mutations: {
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
  protected override contentModules(
    env: WorkspaceStoreBindings,
  ): readonly WorkspaceContentModule[] {
    return [
      createCollabTestTaskModule(),
      ...(env.COLLAB_ROOM
        ? [
            createCollabRoomsWorkspaceModule({
              collabRooms: env.COLLAB_ROOM,
              cloudStorage: env.CLOUD_STORAGE,
            }),
          ]
        : []),
    ];
  }
}

export class CollabRoom extends BaseServerCollabRoom {
  protected override snapshotDebounceMs(): number {
    return 150;
  }

  protected override revisionIdleMs(): number {
    return 800;
  }
}

interface Env extends ApiEnv {
  RELAY_CONTROL: RelayControlPort;
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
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
    if (url.pathname === "/__test/purge-workspace" && request.method === "POST") {
      const workspaceId = url.searchParams.get("workspaceId");
      if (!workspaceId) return Response.json({ error: "missing_workspace" }, { status: 400 });
      await env.WORKSPACE_STORE.getByName(workspaceId).notifyWorkspacePurged();
      return Response.json({ purged: true });
    }
    return handleApiRequest(request, env, env.RELAY_CONTROL, {
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(_controller, env, context) {
    context.waitUntil(sweepApi(env));
  },
} satisfies ExportedHandler<Env>;
