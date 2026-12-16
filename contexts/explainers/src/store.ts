import type { NamespaceMigrationSet, SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { SyncStore, type SyncPullResult, type SyncStoreOptions } from "@sigo/sync-store";
import { z } from "zod";

import {
  EXPLAINER_COLLECTION,
  explainerSummarySchema,
  type ExplainerList,
  type ExplainerSummary,
  type ExplainerVersion,
  type ExplainerVersionKey,
} from "./contract.ts";
import type { ExplainerResult, ValidatedPublication } from "./server.ts";
import type { ExplainerShare } from "./share-contract.ts";
import {
  explainerSharingMigrations,
  flushExplainerShareProjections,
  readExplainerShare,
  readExplainerShareTargets,
  refreshExplainerShare,
  saveExplainerShare,
  SHARE_PROJECTION_ALARM,
  stopExplainerShare,
  type ExplainerShareProjection,
} from "./share-store.ts";

const HOUR = 60 * 60 * 1000;
const RETENTION_MS = 30 * 24 * HOUR;
const STAGED_CONTENT_ALARM = "staged-content";

const migrations: NamespaceMigrationSet = {
  namespace: "explainer",
  prefix: "explainer_",
  migrations: [
    {
      version: 1,
      name: "create_explainers",
      sql: `
      CREATE TABLE explainer_summaries (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        version INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE explainer_versions (
        id TEXT NOT NULL REFERENCES explainer_summaries(id),
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        source_note TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        published_at INTEGER NOT NULL,
        object_key TEXT NOT NULL,
          publish_id TEXT UNIQUE,
          publish_digest TEXT,
        PRIMARY KEY (id, version)
      );
      CREATE TABLE explainer_staged_content (
        object_key TEXT PRIMARY KEY
      );
      CREATE TABLE explainer_lifecycle (
        deleting INTEGER NOT NULL
      );
    `,
    },
  ],
};

const versionRowSchema = z.object({
  title: z.string(),
  sourceNote: z.string(),
  bytes: z.number(),
  publishedAt: z.number(),
  objectKey: z.string(),
});

const stagedRowSchema = z.object({ key: z.string() });
const receiptSchema = z.object({ id: z.uuid(), version: z.number().int(), digest: z.string() });

async function digestBase64(input: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

async function publicationDigest(input: ValidatedPublication): Promise<string> {
  const html = await digestBase64(input.html);
  return digestBase64(
    new Uint8Array(
      new TextEncoder().encode(
        JSON.stringify([input.id ?? null, input.title, input.sourceNote, html]),
      ),
    ),
  );
}

export interface ExplainerContent {
  put(key: string, html: ArrayBuffer): Promise<void>;
  get(key: string): Promise<string | undefined>;
  delete(keys: string[]): Promise<void>;
}

type ExplainerResultPromise<T> = Promise<ExplainerResult<T>>;

export class ExplainerKernel {
  private readonly sync: SyncStore;
  private readonly sqlite: SqliteStore;
  private readonly content: ExplainerContent;
  private readonly projectShare: (projection: ExplainerShareProjection) => Promise<void>;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    content: ExplainerContent,
    options: Pick<SyncStoreOptions, "store" | "onBroadcastChanges" | "alarmScheduler"> & {
      projectShare: (projection: ExplainerShareProjection) => Promise<void>;
    },
  ) {
    this.content = content;
    this.sqlite = options.store;
    this.projectShare = options.projectShare;
    this.sync = new SyncStore({
      ...options,
      migrations: [migrations, explainerSharingMigrations],
      changeLogRetentionMs: RETENTION_MS,
      mutationRetentionMs: RETENTION_MS,
    });
  }

  publish(
    accountId: string,
    input: ValidatedPublication,
  ): ExplainerResultPromise<ExplainerVersionKey> {
    return this.exclusive(async () => {
      const result = await this.publishVersion(accountId, input);
      if (result.ok) await this.flushShares();
      return result;
    });
  }

  private async publishVersion(
    accountId: string,
    input: ValidatedPublication,
  ): ExplainerResultPromise<ExplainerVersionKey> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    const digest = input.publishId ? await publicationDigest(input) : undefined;
    if (input.publishId) {
      const stored = this.sqlite.get(
        "SELECT id, version, publish_digest AS digest FROM explainer_versions WHERE publish_id = ?",
        input.publishId,
      );
      if (stored) {
        const receipt = receiptSchema.parse(stored);
        return receipt.digest === digest
          ? { ok: true, value: { id: receipt.id, version: receipt.version } }
          : { ok: false, code: "PUBLISH_ID_CONFLICT" };
      }
    }
    const prior =
      input.id &&
      this.sqlite.get(
        "SELECT id, title, version, created_at AS createdAt, updated_at AS updatedAt FROM explainer_summaries WHERE id = ?",
        input.id,
      );
    if (input.id && !prior) return { ok: false, code: "NOT_FOUND" };

    const previous = prior ? explainerSummarySchema.parse(prior) : undefined;
    const id = previous?.id ?? crypto.randomUUID();
    const version = (previous?.version ?? 0) + 1;
    const now = Date.now();
    const key = `${accountId}/${id}/${crypto.randomUUID()}.html`;
    // Reserve the immutable object key and schedule cleanup before sending anything to R2.
    await this.sync.write(now, (context) => {
      const { tx } = context;
      tx.run("INSERT INTO explainer_staged_content VALUES (?)", key);
      if (!this.sync.hasAlarm(STAGED_CONTENT_ALARM, tx))
        context.scheduleAlarm(STAGED_CONTENT_ALARM, now + HOUR);
    });
    try {
      await this.content.put(key, input.html);
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }

    await this.sync.write(now, (context) => {
      const { tx } = context;
      const createdAt = previous?.createdAt ?? now;
      tx.run(
        `INSERT INTO explainer_summaries VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, version = excluded.version, updated_at = excluded.updated_at`,
        id,
        input.title,
        version,
        createdAt,
        now,
      );
      tx.run(
        "INSERT INTO explainer_versions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        version,
        input.title,
        input.sourceNote,
        input.html.byteLength,
        now,
        key,
        input.publishId ?? null,
        digest ?? null,
      );
      tx.run("DELETE FROM explainer_staged_content WHERE object_key = ?", key);
      refreshExplainerShare(context, {
        id,
        title: input.title,
        version,
        createdAt,
        updatedAt: now,
      });
      context.emitChange({
        collection: EXPLAINER_COLLECTION,
        op: "upsert",
        entityId: id,
        payload: { id, title: input.title, version, createdAt, updatedAt: now },
      });
    });
    return { ok: true, value: { id, version } };
  }

  async version({ id, version }: ExplainerVersionKey): ExplainerResultPromise<ExplainerVersion> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    const stored = this.sqlite.get(
      `SELECT title, source_note AS sourceNote, bytes, published_at AS publishedAt, object_key AS objectKey
       FROM explainer_versions WHERE id = ? AND version = ?`,
      id,
      version,
    );
    if (!stored) return { ok: false, code: "NOT_FOUND" };
    const { objectKey, ...metadata } = versionRowSchema.parse(stored);
    try {
      const html = await this.content.get(objectKey);
      if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
      if (html !== undefined) return { ok: true, value: { id, version, html, ...metadata } };
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
    return { ok: false, code: "STORAGE_UNAVAILABLE" };
  }

  summary(id: string): ExplainerSummary | null {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return null;
    const row = this.sqlite.get(
      "SELECT id, title, version, created_at AS createdAt, updated_at AS updatedAt FROM explainer_summaries WHERE id = ?",
      id,
    );
    return row ? explainerSummarySchema.parse(row) : null;
  }

  share(id: string): ExplainerShare | null {
    return this.summary(id) ? readExplainerShare(this.sqlite, id) : null;
  }

  shareTargets(): { id: string; workspaceId: string }[] {
    this.sync.ensureMigrated();
    return this.isDeleting() ? [] : readExplainerShareTargets(this.sqlite);
  }

  updateShare(
    id: string,
    target: Pick<ExplainerShare, "workspaceId" | "projectId"> | null,
    expectedEntry?: Pick<ExplainerShare, "workspaceId" | "entryId">,
  ): Promise<ExplainerShare | null | "not_found" | "conflict" | "pending"> {
    return this.exclusive(async () => {
      const summary = this.summary(id);
      if (!summary) return "not_found";
      const existing = this.share(id);
      if (
        expectedEntry &&
        (existing?.entryId !== expectedEntry.entryId ||
          existing.workspaceId !== expectedEntry.workspaceId)
      )
        return "not_found";
      if (target && existing && existing.workspaceId !== target.workspaceId) return "conflict";
      const next = target ? { ...target, entryId: existing?.entryId ?? crypto.randomUUID() } : null;
      await this.sync.write(Date.now(), (context) => {
        if (next) saveExplainerShare(context, summary, next);
        else if (existing) stopExplainerShare(context, id, existing);
      });
      const pending = await this.flushShares();
      return next && pending ? "pending" : next;
    });
  }

  sharedSummary(id: string, workspaceId: string, entryId: string): ExplainerSummary | null {
    const share = this.share(id);
    return share?.workspaceId === workspaceId && share.entryId === entryId
      ? this.summary(id)
      : null;
  }

  private async flushShares(): Promise<boolean> {
    return flushExplainerShareProjections(this.sqlite, this.projectShare);
  }

  list(): ExplainerResult<ExplainerList> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    return {
      ok: true,
      value: this.sqlite.transaction((tx) => ({
        items: this.readSummaries(tx),
        bytes: z
          .object({ total: z.number().int().nonnegative() })
          .parse(tx.get("SELECT COALESCE(SUM(bytes), 0) AS total FROM explainer_versions")).total,
      })),
    };
  }

  subscribe(
    sinceSeq: number,
    onReady: (initial: SyncPullResult | undefined) => void,
  ): Promise<void> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (this.isDeleting()) {
        onReady(undefined);
        return;
      }
      const initial = await this.sync.pull({
        sinceSeq,
        authorize: () => ({}),
        readSnapshot: (tx) => [{ collection: EXPLAINER_COLLECTION, items: this.readSummaries(tx) }],
      });
      onReady(initial);
    });
  }

  private readSummaries(tx: SqliteExecutor): ExplainerSummary[] {
    return tx
      .all(
        `SELECT id, title, version, created_at AS createdAt, updated_at AS updatedAt
       FROM explainer_summaries ORDER BY updated_at DESC, id`,
      )
      .map((row) => explainerSummarySchema.parse(row));
  }

  alarm(): Promise<void> {
    return this.exclusive(async () => {
      const now = Date.now();
      const due = this.sync.dueAlarms(now);
      if (due.some(({ owner }) => owner === STAGED_CONTENT_ALARM)) {
        await this.cleanStagedContent();
      }
      const pending =
        due.some(({ owner }) => owner === SHARE_PROJECTION_ALARM) && (await this.flushShares());
      await this.sync.processAlarms(now, due, ({ owner }) =>
        owner === SHARE_PROJECTION_ALARM && pending ? now + 30_000 : undefined,
      );
    });
  }

  purge(): Promise<void> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (!this.isDeleting()) this.sqlite.run("INSERT INTO explainer_lifecycle VALUES (1)");
      await this.cleanStagedContent();
      const keys = this.sqlite.all("SELECT object_key AS key FROM explainer_versions");
      await this.deleteObjects(keys.map((row) => stagedRowSchema.parse(row).key));
      this.sqlite.transaction((tx) => {
        tx.run("DELETE FROM sharing_outbox");
        tx.run("DELETE FROM sharing_entries");
        tx.run("DELETE FROM explainer_versions");
        tx.run("DELETE FROM explainer_summaries");
        this.sync.clearHistory(tx);
      });
      await this.sync.syncDurableAlarm();
    });
  }

  private isDeleting(): boolean {
    return this.sqlite.get("SELECT deleting FROM explainer_lifecycle") !== undefined;
  }

  private async cleanStagedContent(): Promise<void> {
    const keys = this.sqlite.all("SELECT object_key AS key FROM explainer_staged_content");
    await this.deleteObjects(keys.map((row) => stagedRowSchema.parse(row).key));
    this.sqlite.run("DELETE FROM explainer_staged_content");
  }

  private async deleteObjects(keys: string[]): Promise<void> {
    for (let start = 0; start < keys.length; start += 1000) {
      await this.content.delete(keys.slice(start, start + 1000));
    }
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation);
    this.writes = result.catch(() => undefined);
    return result;
  }
}
