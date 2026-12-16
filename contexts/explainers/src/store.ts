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
import type {
  FollowUp,
  FollowUpList,
  FollowUpResult,
  SignedFollowUp,
  WithdrawFollowUp,
} from "./follow-up-contract.ts";
import { followUpHash, verifyFollowUpProof } from "./follow-up-proof.ts";
import { followUpMigrations, FollowUpQueue } from "./follow-up-store.ts";
import type { ExplainerResult, ValidatedPublication } from "./server.ts";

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
  private readonly followUps: FollowUpQueue;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    content: ExplainerContent,
    options: Pick<SyncStoreOptions, "store" | "onBroadcastChanges" | "alarmScheduler">,
  ) {
    this.content = content;
    this.sqlite = options.store;
    this.followUps = new FollowUpQueue(this.sqlite);
    this.sync = new SyncStore({
      ...options,
      migrations: [migrations, followUpMigrations],
      changeLogRetentionMs: RETENTION_MS,
      mutationRetentionMs: RETENTION_MS,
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

  listFollowUps(id: string): FollowUpResult<FollowUpList> {
    this.sync.ensureMigrated();
    if (!this.acceptsFollowUps(id)) return { ok: false, code: "NOT_FOUND" };
    return { ok: true, value: this.followUps.list(id) };
  }

  enqueueFollowUp(
    accountId: string,
    input: SignedFollowUp,
    retarget: boolean,
  ): Promise<FollowUpResult<FollowUp>> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (!this.acceptsFollowUps(input.id)) return { ok: false, code: "NOT_FOUND" };
      if (!(await verifyFollowUpProof(accountId, input)))
        return { ok: false, code: "INVALID_FOLLOW_UP_PROOF" };
      if (!retarget) {
        const source = await this.version(input);
        if (!source.ok)
          return {
            ok: false,
            code: source.code === "STORAGE_UNAVAILABLE" ? source.code : "NOT_FOUND",
          };
        const [html, note] = await Promise.all([
          followUpHash(source.value.html),
          followUpHash(source.value.sourceNote),
        ]);
        if (input.htmlDigest !== html || input.sourceNoteDigest !== note)
          return { ok: false, code: "INVALID_FOLLOW_UP_PROOF" };
      }
      return this.followUps.write(accountId, input, retarget);
    });
  }

  withdrawFollowUp(input: WithdrawFollowUp): Promise<FollowUpResult<FollowUp>> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (!this.acceptsFollowUps(input.id)) return { ok: false, code: "NOT_FOUND" };
      return this.followUps.withdraw(input);
    });
  }

  private acceptsFollowUps(id: string): boolean {
    return (
      !this.isDeleting() &&
      this.sqlite.get("SELECT id FROM explainer_summaries WHERE id = ?", id) !== undefined
    );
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
      await this.sync.processAlarms(now, due);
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
