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
  type ExplainerPublishReceipt,
  type ExplainerSearchResult,
  type ExplainerThumbnail,
  type ExplainerThumbnailInput,
} from "./contract.ts";
import type { ExplainerResult, ValidatedPublication } from "./server.ts";
import { thumbnailKey, type ExplainerRenderer, encodeThumbnail } from "./store-preview.ts";
import { commitExplainerPublication, STAGED_CONTENT_ALARM } from "./store-publication.ts";
import { purgeExpiredExplainers, readExplainerHistory, versionVisible } from "./store-retention.ts";
import { explainerMigrations, summaryColumns } from "./store-schema.ts";
import {
  backfillExplainerSearch,
  explainerSearchMigrations,
  searchExplainers,
} from "./store-search.ts";

const HOUR = 60 * 60 * 1000;

const DELETED_CONTENT_ALARM = "deleted-content";
const SEARCH_BACKFILL_ALARM = "search-backfill";

const versionRowSchema = z.object({
  title: z.string(),
  sourceNote: z.string(),
  bytes: z.number(),
  publishedAt: z.number(),
  objectKey: z.string(),
});

const stagedRowSchema = z.object({ key: z.string() });
export interface ExplainerContent {
  put(key: string, html: ArrayBuffer): Promise<void>;
  get(key: string): Promise<string | undefined>;
  getThumbnail?(key: string): Promise<ArrayBuffer | undefined>;
  delete(keys: string[]): Promise<void>;
  purgePrefix(prefix: string): Promise<void>;
}

type ExplainerResultPromise<T> = Promise<ExplainerResult<T>>;

export class ExplainerKernel {
  private readonly sync: SyncStore;
  private readonly sqlite: SqliteStore;
  private readonly content: ExplainerContent;
  private readonly render: ExplainerRenderer | undefined;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    content: ExplainerContent,
    options: Pick<SyncStoreOptions, "store" | "onBroadcastChanges" | "alarmScheduler"> & {
      render?: ExplainerRenderer | undefined;
    },
  ) {
    this.content = content;
    this.render = options.render;
    this.sqlite = options.store;
    this.sync = new SyncStore({
      ...options,
      migrations: [explainerMigrations, explainerSearchMigrations],
      changeLogRetentionMs: EXPLAINER_RETENTION_MS,
      mutationRetentionMs: EXPLAINER_RETENTION_MS,
    });
  }

  publish(
    accountId: string,
    input: ValidatedPublication,
  ): ExplainerResultPromise<ExplainerPublishReceipt> {
    return this.exclusive(() => this.publishVersion(accountId, input));
  }

  private async publishVersion(
    accountId: string,
    input: ValidatedPublication,
  ): ExplainerResultPromise<ExplainerPublishReceipt> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    return commitExplainerPublication({
      accountId,
      input,
      content: this.content,
      sqlite: this.sqlite,
      sync: this.sync,
      getSummary: (id) => this.getSummary(id),
      render: this.render,
    });
  }

  search(query: string): ExplainerResultPromise<ExplainerSearchResult> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
      await this.fillSearchIndex();
      return { ok: true, value: searchExplainers(this.sqlite, query) };
    });
  }

  private async fillSearchIndex(): Promise<void> {
    const pending = await backfillExplainerSearch(this.sqlite, (key) => this.content.get(key));
    if (pending && !this.sync.hasAlarm(SEARCH_BACKFILL_ALARM)) {
      const now = Date.now();
      await this.sync.write(now, (context) =>
        context.scheduleAlarm(SEARCH_BACKFILL_ALARM, now + HOUR),
      );
    }
  }

  async thumbnail(
    { id, version, width }: ExplainerThumbnailInput,
    days: ExplainerHistoryDays,
  ): ExplainerResultPromise<ExplainerThumbnail> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    const row = this.sqlite.get(
      `SELECT v.object_key AS key, v.published_at AS publishedAt
       FROM explainer_versions v JOIN explainersearch_versions p USING (id, version)
       WHERE v.id = ? AND v.version = ? AND CASE ? WHEN 'phone' THEN p.phone ELSE p.desktop END = 1`,
      id,
      version,
      width,
    );
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const { key, publishedAt } = z.object({ key: z.string(), publishedAt: z.number() }).parse(row);
    const visible = () => {
      const latest = this.getSummary(id);
      return (
        latest &&
        latest.deletedAt == null &&
        versionVisible({ version, publishedAt }, latest.version, days, Date.now())
      );
    };
    if (!visible()) return { ok: false, code: "NOT_FOUND" };
    try {
      const bytes = await this.content.getThumbnail?.(thumbnailKey(key, width));
      if (bytes && !this.isDeleting() && visible()) {
        return { ok: true, value: { png: encodeThumbnail(bytes) } };
      }
      return { ok: false, code: "NOT_FOUND" };
    } catch {
      return { ok: false, code: "STORAGE_UNAVAILABLE" };
    }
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
      const searchPending =
        due.some(({ owner }) => owner === SEARCH_BACKFILL_ALARM) &&
        (await backfillExplainerSearch(this.sqlite, (key) => this.content.get(key)));
      await this.sync.processAlarms(now, due, ({ owner }) => {
        if (owner === DELETED_CONTENT_ALARM) return nextDeletion;
        if (owner === SEARCH_BACKFILL_ALARM && searchPending) return now + HOUR;
      });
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
