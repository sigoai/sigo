import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { SyncStore, type SyncPullResult, type SyncStoreOptions } from "@sigo/sync-store";
import { z } from "zod";

import {
  EXPLAINER_COLLECTION,
  EXPLAINER_RETENTION_MS,
  explainerSummarySchema,
  type ExplainerList,
  type ExplainerHistory,
  type ExplainerHistoryDays,
  type RestoreExplainerVersion,
  type RecoverExplainer,
  type ExplainerSummary,
  type ExplainerVersion,
  type ExplainerVersionKey,
} from "./contract.ts";
import type { ExplainerResult, ValidatedPublication } from "./server.ts";
import { publicationDigest } from "./store-publication.ts";
import { purgeExpiredExplainers, readExplainerHistory, versionVisible } from "./store-retention.ts";
import { explainerMigrations, summaryColumns } from "./store-schema.ts";

const HOUR = 60 * 60 * 1000;

const DELETED_CONTENT_ALARM = "deleted-content";
const STAGED_CONTENT_ALARM = "staged-content";

const versionRowSchema = z.object({
  title: z.string(),
  sourceNote: z.string(),
  bytes: z.number(),
  publishedAt: z.number(),
  objectKey: z.string(),
});

const stagedRowSchema = z.object({ key: z.string() });
const receiptSchema = z.object({ id: z.uuid(), version: z.number().int(), digest: z.string() });

export interface ExplainerContent {
  put(key: string, html: ArrayBuffer): Promise<void>;
  get(key: string): Promise<string | undefined>;
  delete(keys: string[]): Promise<void>;
  purgePrefix(prefix: string): Promise<void>;
}

type ExplainerResultPromise<T> = Promise<ExplainerResult<T>>;

export class ExplainerKernel {
  private readonly sync: SyncStore;
  private readonly sqlite: SqliteStore;
  private readonly content: ExplainerContent;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    content: ExplainerContent,
    options: Pick<SyncStoreOptions, "store" | "onBroadcastChanges" | "alarmScheduler">,
  ) {
    this.content = content;
    this.sqlite = options.store;
    this.sync = new SyncStore({
      ...options,
      migrations: [explainerMigrations],
      changeLogRetentionMs: EXPLAINER_RETENTION_MS,
      mutationRetentionMs: EXPLAINER_RETENTION_MS,
    });
  }

  publish(
    accountId: string,
    input: ValidatedPublication,
  ): ExplainerResultPromise<ExplainerVersionKey> {
    return this.exclusive(() => this.publishVersion(accountId, input));
  }

  private async publishVersion(
    accountId: string,
    input: ValidatedPublication,
  ): ExplainerResultPromise<ExplainerVersionKey> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    if (input.id && this.getSummary(input.id)?.deletedAt != null)
      return { ok: false, code: "NOT_FOUND" };
    const digest = input.publishId ? await publicationDigest(input) : undefined;
    if (input.publishId) {
      const stored = this.sqlite.get(
        "SELECT id, version, publish_digest AS digest FROM explainer_versions WHERE publish_id = ?",
        input.publishId,
      );
      if (stored) {
        const receipt = receiptSchema.parse(stored);
        if (this.getSummary(receipt.id)?.deletedAt != null) return { ok: false, code: "NOT_FOUND" };
        return receipt.digest === digest
          ? { ok: true, value: { id: receipt.id, version: receipt.version } }
          : { ok: false, code: "PUBLISH_ID_CONFLICT" };
      }
    }
    const previous = input.id ? this.getSummary(input.id) : undefined;
    if (input.id && (!previous || previous.deletedAt != null))
      return { ok: false, code: "NOT_FOUND" };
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
        `INSERT INTO explainer_summaries (id, title, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, version = excluded.version, updated_at = excluded.updated_at`,
        id,
        input.title,
        version,
        createdAt,
        now,
      );
      tx.run(
        `INSERT INTO explainer_versions (id, version, title, source_note, bytes, published_at, object_key, publish_id, publish_digest, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        version,
        input.title,
        input.sourceNote,
        input.html.byteLength,
        now,
        key,
        input.publishId ?? null,
        digest ?? null,
        input.reason ?? null,
      );
      tx.run("DELETE FROM explainer_staged_content WHERE object_key = ?", key);
      context.emitChange({
        collection: EXPLAINER_COLLECTION,
        op: "upsert",
        entityId: id,
        payload: {
          id,
          title: input.title,
          version,
          createdAt,
          updatedAt: now,
          lastUsedAt: previous?.lastUsedAt ?? createdAt,
        },
      });
    });
    return { ok: true, value: { id, version } };
  }

  history(id: string, days: ExplainerHistoryDays): ExplainerResult<ExplainerHistory> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    const latest = this.getSummary(id);
    if (!latest || latest.deletedAt != null) return { ok: false, code: "NOT_FOUND" };
    return { ok: true, value: readExplainerHistory(this.sqlite, latest, days) };
  }

  restoreVersion(
    accountId: string,
    { id, version, latestVersion }: RestoreExplainerVersion,
    days: ExplainerHistoryDays,
  ): ExplainerResultPromise<ExplainerVersionKey> {
    return this.exclusive(async () => {
      const prior = await this.version({ id, version }, days);
      if (!prior.ok) return prior;
      if (this.getSummary(id)?.version !== latestVersion || version >= latestVersion)
        return { ok: false, code: "VERSION_CONFLICT" };
      return this.publishVersion(accountId, {
        id,
        title: prior.value.title,
        html: new Uint8Array(new TextEncoder().encode(prior.value.html)).buffer,
        sourceNote: prior.value.sourceNote,
        reason: `Restored from v${version}`,
      });
    });
  }

  private getSummary(id: string): ExplainerSummary | undefined {
    const row = this.sqlite.get(
      `SELECT ${summaryColumns} FROM explainer_summaries WHERE id = ?`,
      id,
    );
    return row ? explainerSummarySchema.parse(row) : undefined;
  }

  async version(
    { id, version }: ExplainerVersionKey,
    days: ExplainerHistoryDays,
  ): ExplainerResultPromise<ExplainerVersion> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    const latest = this.getSummary(id);
    if (!latest || latest.deletedAt != null) return { ok: false, code: "NOT_FOUND" };
    const stored = this.sqlite.get(
      `SELECT title, source_note AS sourceNote, bytes, published_at AS publishedAt, object_key AS objectKey
       FROM explainer_versions WHERE id = ? AND version = ?`,
      id,
      version,
    );
    if (!stored) return { ok: false, code: "NOT_FOUND" };
    const { objectKey, ...metadata } = versionRowSchema.parse(stored);
    if (!versionVisible({ version, ...metadata }, latest.version, days, Date.now()))
      return { ok: false, code: "NOT_FOUND" };
    try {
      const html = await this.content.get(objectKey);
      const current = this.getSummary(id);
      if (
        this.isDeleting() ||
        !current ||
        current.deletedAt != null ||
        !versionVisible({ version, ...metadata }, current.version, days, Date.now())
      )
        return { ok: false, code: "NOT_FOUND" };
      if (html !== undefined) return { ok: true, value: { id, version, html, ...metadata } };
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
    return { ok: false, code: "STORAGE_UNAVAILABLE" };
  }

  list(): ExplainerResult<ExplainerList> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    return {
      ok: true,
      value: this.sqlite.transaction((tx) => ({
        items: this.readSummaries(tx).filter(({ deletedAt }) => deletedAt == null),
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
        `SELECT ${summaryColumns} FROM explainer_summaries
         WHERE deleted_at IS NULL OR deleted_at > ? ORDER BY updated_at DESC, id`,
        Date.now() - EXPLAINER_RETENTION_MS,
      )
      .map((row) => explainerSummarySchema.parse(row));
  }

  recordUse(id: string): ExplainerResultPromise<ExplainerSummary> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      const prior = this.getSummary(id);
      if (this.isDeleting() || !prior || prior.deletedAt != null)
        return { ok: false, code: "NOT_FOUND" };
      const now = Date.now();
      const value = { ...prior, lastUsedAt: now };
      await this.sync.write(now, (system) => {
        system.tx.run("UPDATE explainer_summaries SET last_used_at = ? WHERE id = ?", now, id);
        system.emitChange({
          collection: EXPLAINER_COLLECTION,
          op: "upsert",
          entityId: id,
          payload: value,
        });
      });
      return { ok: true, value };
    });
  }

  delete(id: string): ExplainerResultPromise<ExplainerSummary> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      const prior = this.getSummary(id);
      const now = Date.now();
      if (
        this.isDeleting() ||
        !prior ||
        (prior.deletedAt != null && prior.deletedAt <= now - EXPLAINER_RETENTION_MS)
      )
        return { ok: false, code: "NOT_FOUND" };
      if (prior.deletedAt != null) return { ok: true, value: prior };
      const value = { ...prior, deletedAt: now };
      await this.sync.write(now, (system) => {
        system.tx.run("UPDATE explainer_summaries SET deleted_at = ? WHERE id = ?", now, id);
        if (!this.sync.hasAlarm(DELETED_CONTENT_ALARM, system.tx))
          system.scheduleAlarm(DELETED_CONTENT_ALARM, now + EXPLAINER_RETENTION_MS);
        system.emitChange({
          collection: EXPLAINER_COLLECTION,
          op: "upsert",
          entityId: id,
          payload: value,
        });
      });
      return { ok: true, value };
    });
  }

  recover({ id, deletedAt }: RecoverExplainer): ExplainerResultPromise<ExplainerSummary> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      const prior = this.getSummary(id);
      const now = Date.now();
      if (
        this.isDeleting() ||
        !prior ||
        (prior.deletedAt != null && prior.deletedAt <= now - EXPLAINER_RETENTION_MS)
      )
        return { ok: false, code: "NOT_FOUND" };
      if (prior.deletedAt == null) return { ok: true, value: prior };
      if (prior.deletedAt !== deletedAt) return { ok: false, code: "DELETION_CONFLICT" };
      const value = { ...prior, lastUsedAt: now, deletedAt: null };
      await this.sync.write(now, (system) => {
        system.tx.run(
          "UPDATE explainer_summaries SET deleted_at = NULL, last_used_at = ? WHERE id = ?",
          now,
          id,
        );
        system.emitChange({
          collection: EXPLAINER_COLLECTION,
          op: "upsert",
          entityId: id,
          payload: value,
        });
      });
      return { ok: true, value };
    });
  }

  alarm(accountId: string): Promise<void> {
    return this.exclusive(async () => {
      const now = Date.now();
      const due = this.sync.dueAlarms(now);
      if (due.some(({ owner }) => owner === STAGED_CONTENT_ALARM)) {
        await this.cleanStagedContent();
      }
      let nextDeletion: number | undefined;
      if (due.some(({ owner }) => owner === DELETED_CONTENT_ALARM)) {
        nextDeletion = await purgeExpiredExplainers(
          this.sqlite,
          this.sync,
          this.content,
          accountId,
          now,
        );
      }
      await this.sync.processAlarms(now, due, ({ owner }) =>
        owner === DELETED_CONTENT_ALARM ? nextDeletion : undefined,
      );
    });
  }

  purge(accountId: string): Promise<void> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (!this.isDeleting()) this.sqlite.run("INSERT INTO explainer_lifecycle VALUES (1)");
      await this.cleanStagedContent();
      await this.content.purgePrefix(`${accountId}/`);
      this.sqlite.transaction((tx) => {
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
