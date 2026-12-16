import type { NamespaceMigrationSet, SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore, SyncWriteContext } from "@sigo/sync-store";
import { z } from "zod";

import type { ExplainerSummary } from "./contract.ts";
import { explainerShareSchema, type ExplainerShare } from "./share-contract.ts";
import { markExplainerUsed } from "./store-lifecycle.ts";
import {
  readExplainerWorkspaceCopy,
  type ExplainerWorkspaceCopyPort,
} from "./store-workspace-copy.ts";

export const SHARE_PROJECTION_ALARM = "workspace-sharing";

export const explainerSharingMigrations: NamespaceMigrationSet = {
  namespace: "explainer-sharing",
  prefix: "sharing_",
  migrations: [
    {
      version: 1,
      name: "create_shares",
      sql: `
        CREATE TABLE sharing_entries (
          id TEXT PRIMARY KEY,
          entry_id TEXT NOT NULL UNIQUE,
          workspace_id TEXT NOT NULL,
          project_id TEXT
        );
        CREATE TABLE sharing_outbox (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_id TEXT NOT NULL UNIQUE,
          workspace_id TEXT NOT NULL,
          payload TEXT
        );
      `,
    },
    {
      version: 2,
      name: "record_share_membership_generation",
      sql: "ALTER TABLE sharing_entries ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;",
    },
  ],
};

interface ShareProjectionPayload extends ExplainerShare {
  id: string;
  title: string;
  version: number;
  updatedAt: number;
  generation?: number | undefined;
}

const projectionPayloadSchema: z.ZodType<ShareProjectionPayload> = z.object({
  entryId: z.uuid(),
  workspaceId: z.string(),
  projectId: z.uuid().nullable(),
  id: z.uuid(),
  title: z.string(),
  version: z.number().int().positive(),
  updatedAt: z.number().int().nonnegative(),
  generation: z.number().int().nonnegative().optional(),
});

const projectionRowSchema = z.object({
  sequence: z.number().int().positive(),
  entryId: z.uuid(),
  workspaceId: z.string(),
  payload: z.string().nullable(),
});

export interface ExplainerShareProjection {
  sequence: number;
  entryId: string;
  workspaceId: string;
  payload: ShareProjectionPayload | null;
}

export function readExplainerShare(tx: SqliteExecutor, id: string): ExplainerShare | null {
  const row = tx.get(
    "SELECT entry_id AS entryId, workspace_id AS workspaceId, project_id AS projectId FROM sharing_entries WHERE id = ?",
    id,
  );
  return row ? explainerShareSchema.parse(row) : null;
}

export function readExplainerShareTargets(
  tx: SqliteExecutor,
): { id: string; workspaceId: string }[] {
  return tx
    .all("SELECT id, workspace_id AS workspaceId FROM sharing_entries")
    .map((row) => z.object({ id: z.uuid(), workspaceId: z.string() }).parse(row));
}

export function saveExplainerShare(
  context: SyncWriteContext,
  summary: ExplainerSummary,
  share: ExplainerShare,
  generation: number,
): void {
  context.tx.run(
    `INSERT INTO sharing_entries (id, entry_id, workspace_id, project_id, generation) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id`,
    summary.id,
    share.entryId,
    share.workspaceId,
    share.projectId,
    generation,
  );
  enqueueProjection(context, share, shareProjection(summary, share, generation));
}

function shareProjection(
  { id, title, version, updatedAt }: ExplainerSummary,
  share: ExplainerShare,
  generation: number,
): ShareProjectionPayload {
  return { id, title, version, updatedAt, ...share, generation };
}

function shareGeneration(tx: SqliteExecutor, id: string): number {
  const row = tx.get("SELECT generation FROM sharing_entries WHERE id = ?", id);
  return row ? z.object({ generation: z.number() }).parse(row).generation : 0;
}

export function refreshExplainerShare(context: SyncWriteContext, summary: ExplainerSummary): void {
  const share = readExplainerShare(context.tx, summary.id);
  if (share)
    enqueueProjection(
      context,
      share,
      shareProjection(summary, share, shareGeneration(context.tx, summary.id)),
    );
}

export function stopExplainerShare(
  context: SyncWriteContext,
  id: string,
  share: ExplainerShare,
): void {
  context.tx.run("DELETE FROM sharing_entries WHERE id = ?", id);
  enqueueProjection(context, share, null);
}

function enqueueProjection(
  context: SyncWriteContext,
  share: ExplainerShare,
  payload: ExplainerShareProjection["payload"],
): void {
  context.tx.run("DELETE FROM sharing_outbox WHERE entry_id = ?", share.entryId);
  context.tx.run(
    "INSERT INTO sharing_outbox (entry_id, workspace_id, payload) VALUES (?, ?, ?)",
    share.entryId,
    share.workspaceId,
    payload === null ? null : JSON.stringify(payload),
  );
  context.scheduleAlarm(SHARE_PROJECTION_ALARM, context.now + 30_000);
}

export async function flushExplainerShareProjections(
  tx: SqliteExecutor,
  project: (projection: ExplainerShareProjection) => Promise<void>,
): Promise<boolean> {
  const rows = tx.all(
    "SELECT sequence, entry_id AS entryId, workspace_id AS workspaceId, payload FROM sharing_outbox ORDER BY sequence LIMIT 32",
  );
  for (const raw of rows) {
    const row = projectionRowSchema.parse(raw);
    try {
      await project({
        ...row,
        payload:
          row.payload === null
            ? null
            : projectionPayloadSchema.parse(JSON.parse(row.payload) as unknown),
      });
      tx.run("DELETE FROM sharing_outbox WHERE sequence = ?", row.sequence);
    } catch {
      // The authoritative transaction has committed. Its durable alarm retries the projection.
    }
  }
  return tx.get("SELECT sequence FROM sharing_outbox LIMIT 1") !== undefined;
}

interface SharingOptions {
  sqlite: SqliteStore;
  sync: SyncStore;
  current: (id: string) => ExplainerSummary | undefined;
  exclusive: <T>(operation: () => Promise<T>) => Promise<T>;
  project: (projection: ExplainerShareProjection) => Promise<void>;
  workspaceCopies?: ExplainerWorkspaceCopyPort | undefined;
}

export class ExplainerSharing {
  private readonly options: SharingOptions;

  constructor(options: SharingOptions) {
    this.options = options;
  }

  share(id: string): ExplainerShare | null {
    const { sync, sqlite, current } = this.options;
    sync.ensureMigrated();
    return current(id) ? readExplainerShare(sqlite, id) : null;
  }

  targets(): { id: string; workspaceId: string }[] {
    const { sync, sqlite, current } = this.options;
    sync.ensureMigrated();
    return readExplainerShareTargets(sqlite).filter(({ id }) => current(id));
  }

  update(
    id: string,
    target: Pick<ExplainerShare, "workspaceId" | "projectId"> | null,
    expectedEntry?: Pick<ExplainerShare, "workspaceId" | "entryId"> | null,
    expectedVersion?: number,
  ): Promise<ExplainerShare | null | "not_found" | "conflict" | "pending" | "forbidden"> {
    const { sync, sqlite, current, exclusive } = this.options;
    return exclusive(async () => {
      sync.ensureMigrated();
      const summary = current(id);
      if (!summary) return "not_found";
      if (expectedVersion !== undefined && summary.version !== expectedVersion) return "conflict";
      await this.retainDeparted({ id });
      const existing = readExplainerShare(sqlite, id);
      if (
        expectedEntry &&
        (existing?.entryId !== expectedEntry.entryId ||
          existing.workspaceId !== expectedEntry.workspaceId)
      )
        return "not_found";
      if (
        target &&
        existing &&
        (expectedEntry === null || existing.workspaceId !== target.workspaceId)
      )
        return "conflict";
      const membership =
        target && this.options.workspaceCopies
          ? await this.options.workspaceCopies.membership(target.workspaceId, 0)
          : undefined;
      if (
        membership === null ||
        (membership &&
          (membership.deleting ||
            membership.deletedAt !== null ||
            !membership.role ||
            membership.role === "guest"))
      )
        return "forbidden";
      const next = target ? { ...target, entryId: existing?.entryId ?? crypto.randomUUID() } : null;
      const now = Date.now();
      await sync.write(now, (context) => {
        if (next) {
          saveExplainerShare(
            context,
            summary,
            next,
            existing ? shareGeneration(context.tx, id) : (membership?.generation ?? 0),
          );
          markExplainerUsed(context, summary, now);
        } else if (existing) stopExplainerShare(context, id, existing);
      });
      await this.flush();
      return next &&
        sqlite.get("SELECT sequence FROM sharing_outbox WHERE entry_id = ?", next.entryId)
        ? "pending"
        : next;
    });
  }

  reconcileDeparted(workspaceId: string): Promise<void> {
    return this.options.exclusive(() => this.retainDeparted({ workspaceId }));
  }

  async retainDeparted(filter: {
    id?: string;
    workspaceId?: string;
    accountPurge?: boolean;
  }): Promise<void> {
    const { sync, sqlite, workspaceCopies } = this.options;
    if (!workspaceCopies) return;
    sync.ensureMigrated();
    for (const { id, workspaceId } of readExplainerShareTargets(sqlite)) {
      if (
        (filter.id && id !== filter.id) ||
        (filter.workspaceId && workspaceId !== filter.workspaceId)
      )
        continue;
      const share = readExplainerShare(sqlite, id);
      if (!share) continue;
      const generation = shareGeneration(sqlite, id);
      const membership = await workspaceCopies.membership(workspaceId, generation);
      const accountPurge = filter.accountPurge || membership?.deleting;
      if (membership && membership.role && membership.generation === generation && !accountPurge)
        continue;
      if (membership && (!accountPurge || membership.role !== "owner")) {
        const copy = readExplainerWorkspaceCopy(
          sqlite,
          id,
          share,
          membership.departureName || membership.profileName || "Workspace member",
        );
        if (copy) await workspaceCopies.deliver(copy);
      }
      await sync.write(Date.now(), ({ tx }) => {
        tx.run("DELETE FROM sharing_entries WHERE entry_id = ?", share.entryId);
        tx.run("DELETE FROM sharing_outbox WHERE entry_id = ?", share.entryId);
      });
    }
  }

  withActiveShare<T>(
    id: string,
    workspaceId: string,
    entryId: string,
    operation: () => Promise<T>,
  ): Promise<T | null> {
    return this.options.exclusive(async () => {
      return this.summary(id, workspaceId, entryId) ? operation() : null;
    });
  }

  summary(id: string, workspaceId: string, entryId: string): ExplainerSummary | null {
    const share = this.share(id);
    return share?.workspaceId === workspaceId && share.entryId === entryId
      ? (this.options.current(id) ?? null)
      : null;
  }

  flush(): Promise<boolean> {
    return flushExplainerShareProjections(this.options.sqlite, this.options.project);
  }

  async stopAll(): Promise<void> {
    const { sqlite, sync } = this.options;
    await sync.write(Date.now(), (context) => {
      for (const { id } of readExplainerShareTargets(sqlite)) {
        const share = readExplainerShare(context.tx, id);
        if (share) stopExplainerShare(context, id, share);
      }
    });
  }

  async retryAfterPurge(): Promise<void> {
    if (await this.flush()) {
      const now = Date.now();
      await this.options.sync.write(now, (context) =>
        context.scheduleAlarm(SHARE_PROJECTION_ALARM, now + 30_000),
      );
    }
  }
}
