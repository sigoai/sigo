import type { SqliteStore } from "@sigo/sqlite-store";
import { SyncStore, type SyncPullResult, type SyncStoreOptions } from "@sigo/sync-store";

import {
  EXPLAINER_COLLECTION,
  EXPLAINER_RETENTION_MS,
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
import { ExplainerFollowUps, followUpMigrations } from "./follow-up-store.ts";
import type { PublicLinkCommand, PublicLinkValue } from "./public-link-contract.ts";
import {
  ExplainerPublicLinks,
  PUBLIC_LINK_ALARM,
  publicLinkMigrations,
  type PublicExplainerBucket,
} from "./public-link-store.ts";
import {
  publicRemovalMigrations,
  type PublicRemovalCommand,
  type PublicRemovalReceipt,
} from "./public-removal-store.ts";
import type { ExplainerResult, ValidatedPublication } from "./server.ts";
import {
  ExplainerSharing,
  explainerSharingMigrations,
  SHARE_PROJECTION_ALARM,
  type ExplainerShareProjection,
} from "./share-store.ts";
import {
  DELETED_CONTENT_ALARM,
  markExplainerUsed,
  recoverExplainer,
  softDeleteExplainer,
} from "./store-lifecycle.ts";
import { readExplainerThumbnail, type ExplainerRenderer } from "./store-preview.ts";
import {
  cleanStagedContent,
  commitExplainerPublication,
  STAGED_CONTENT_ALARM,
  type ExplainerContent,
} from "./store-publication.ts";
import {
  purgeExpiredExplainers,
  readExplainerHistory,
  readExplainerVersion,
} from "./store-retention.ts";
import {
  explainerMigrations,
  readExplainerList,
  readExplainerSummaries,
  readExplainerSummary,
} from "./store-schema.ts";
import {
  backfillExplainerSearch,
  explainerSearchMigrations,
  searchExplainers,
} from "./store-search.ts";
import { ExplainerSourceComparisons } from "./store-source-comparison.ts";
import type { ExplainerWorkspaceCopyPort } from "./store-workspace-copy.ts";

const HOUR = 60 * 60 * 1000;

const SEARCH_BACKFILL_ALARM = "search-backfill";

export class ExplainerKernel {
  private readonly sync: SyncStore;
  private readonly sqlite: SqliteStore;
  private readonly content: ExplainerContent;
  private readonly render: ExplainerRenderer | undefined;
  private readonly publicationBudget: ((accountId: string) => Promise<number>) | undefined;
  private readonly publicLinks: ExplainerPublicLinks;
  readonly sharing: ExplainerSharing;
  readonly followUps: ExplainerFollowUps;
  readonly sourceComparisons: ExplainerSourceComparisons;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    content: ExplainerContent,
    options: Pick<SyncStoreOptions, "store" | "onBroadcastChanges" | "alarmScheduler"> & {
      publicBucket?: PublicExplainerBucket | undefined;
      render?: ExplainerRenderer | undefined;
      publicationBudget?: (accountId: string) => Promise<number>;
      projectShare: (projection: ExplainerShareProjection) => Promise<void>;
      workspaceCopies?: ExplainerWorkspaceCopyPort | undefined;
    },
  ) {
    this.content = content;
    this.render = options.render;
    this.publicationBudget = options.publicationBudget;
    this.sqlite = options.store;
    this.sync = new SyncStore({
      ...options,
      migrations: [
        explainerMigrations,
        followUpMigrations,
        explainerSharingMigrations,
        explainerSearchMigrations,
        publicLinkMigrations,
        publicRemovalMigrations,
      ],
      changeLogRetentionMs: EXPLAINER_RETENTION_MS,
      mutationRetentionMs: EXPLAINER_RETENTION_MS,
    });
    this.followUps = new ExplainerFollowUps({
      sqlite: this.sqlite,
      sync: this.sync,
      current: (id) => this.current(id),
      exclusive: (operation) => this.exclusive(operation),
      version: (key, days) => this.version(key, days),
    });
    this.publicLinks = new ExplainerPublicLinks({
      sqlite: this.sqlite,
      sync: this.sync,
      bucket: options.publicBucket,
      read: (id, version) => this.version({ id, version }, null),
    });
    this.sourceComparisons = new ExplainerSourceComparisons(this.sqlite, {
      current: (id) => this.current(id),
      publicVersion: (id) => this.publicLinks.state(id)?.version,
      ensureMigrated: () => this.sync.ensureMigrated(),
    });
    this.sharing = new ExplainerSharing({
      sqlite: this.sqlite,
      sync: this.sync,
      current: (id) => this.current(id),
      exclusive: (operation) => this.exclusive(operation),
      project: options.projectShare,
      workspaceCopies: options.workspaceCopies,
    });
  }

  publish(
    accountId: string,
    input: ValidatedPublication,
  ): Promise<ExplainerResult<ExplainerPublishReceipt>> {
    return this.exclusive(() => this.publishVersion(accountId, input));
  }

  private async publishVersion(
    accountId: string,
    input: ValidatedPublication,
  ): Promise<ExplainerResult<ExplainerPublishReceipt>> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    const result = await commitExplainerPublication({
      accountId,
      input,
      content: this.content,
      sqlite: this.sqlite,
      sync: this.sync,
      getSummary: (id) => readExplainerSummary(this.sqlite, id),
      render: this.render,
      publicationBudget: this.publicationBudget,
      beforeCommit: (id) => this.sharing.retainDeparted({ id }),
    });
    if (result.ok) await this.sharing.flush();
    return result;
  }

  search(
    query: string,
    shared?: { workspaceId: string; entries: readonly { id: string; entryId: string }[] },
  ): Promise<ExplainerResult<ExplainerSearchResult>> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
      await this.fillSearchIndex();
      const entries = shared?.entries.filter(({ id, entryId }) =>
        this.sharing.summary(id, shared.workspaceId, entryId),
      );
      const result = searchExplainers(
        this.sqlite,
        query,
        entries?.map(({ id }) => id),
      );
      if (!shared) return { ok: true, value: result };
      const publicIds = new Map(entries?.map(({ id, entryId }) => [id, entryId]));
      const hits = result.hits.flatMap((hit) => {
        const id = publicIds.get(hit.id);
        return id ? [{ ...hit, id, workspaceId: shared.workspaceId }] : [];
      });
      return { ok: true, value: { hits } };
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

  thumbnail(
    input: ExplainerThumbnailInput,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerThumbnail>> {
    this.sync.ensureMigrated();
    return readExplainerThumbnail(this.sqlite, this.content, input, days, () => this.isDeleting());
  }

  history(id: string, days: ExplainerHistoryDays): ExplainerResult<ExplainerHistory> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    const latest = readExplainerSummary(this.sqlite, id);
    if (!latest || latest.deletedAt != null) return { ok: false, code: "NOT_FOUND" };
    return {
      ok: true,
      value: readExplainerHistory(this.sqlite, latest, days, this.publicLinks.state(id)?.version),
    };
  }

  restoreVersion(
    accountId: string,
    { id, version, latestVersion }: RestoreExplainerVersion,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerVersionKey>> {
    return this.exclusive(async () => {
      const prior = await this.version({ id, version }, days);
      if (!prior.ok) return prior;
      if (
        readExplainerSummary(this.sqlite, id)?.version !== latestVersion ||
        version >= latestVersion
      )
        return { ok: false, code: "VERSION_CONFLICT" };
      return this.publishVersion(accountId, {
        id,
        title: prior.value.title,
        html: new Uint8Array(new TextEncoder().encode(prior.value.html)).buffer,
        sourceNote: prior.value.sourceNote,
        origin: prior.value.origin,
        retainComputerOrigin: true,
        reason: `Restored from v${version}`,
      });
    });
  }

  version(
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerVersion>> {
    this.sync.ensureMigrated();
    return readExplainerVersion(
      this.sqlite,
      this.content,
      key,
      days,
      () => (this.isDeleting() ? undefined : readExplainerSummary(this.sqlite, key.id)),
      () => this.publicLinks.state(key.id)?.version,
    );
  }

  list(): ExplainerResult<ExplainerList> {
    this.sync.ensureMigrated();
    if (this.isDeleting()) return { ok: false, code: "NOT_FOUND" };
    return {
      ok: true,
      value: this.sqlite.transaction((tx) =>
        readExplainerList(tx, Date.now() - EXPLAINER_RETENTION_MS),
      ),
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
        readSnapshot: (tx) => [
          {
            collection: EXPLAINER_COLLECTION,
            items: readExplainerSummaries(tx, Date.now() - EXPLAINER_RETENTION_MS),
          },
        ],
      });
      onReady(initial);
    });
  }

  recordUse(id: string): Promise<ExplainerResult<ExplainerSummary>> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      const prior = readExplainerSummary(this.sqlite, id);
      if (this.isDeleting() || !prior || prior.deletedAt != null)
        return { ok: false, code: "NOT_FOUND" };
      const now = Date.now();
      const value = await this.sync.write(now, (system) => markExplainerUsed(system, prior, now));
      return { ok: true, value };
    });
  }

  publicLink(
    id: string,
    command?: PublicLinkCommand,
    name: string | null = null,
  ): Promise<ExplainerResult<PublicLinkValue>> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      const summary = this.current(id);
      if (!summary) return { ok: false, code: "NOT_FOUND" };
      return command
        ? this.publicLinks.change(id, summary.version, command, name)
        : this.publicLinks.status(id, summary.version);
    });
  }

  takeDownPublicLink(input: PublicRemovalCommand): Promise<PublicRemovalReceipt | null> {
    return this.exclusive(() => {
      this.sync.ensureMigrated();
      return this.publicLinks.takeDown(input.id, input.decisionId, input.reportedSlug);
    });
  }

  delete(id: string): Promise<ExplainerResult<ExplainerSummary>> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (!(await this.publicLinks.revoke(id))) return { ok: false, code: "STORAGE_UNAVAILABLE" };
      if (!this.isDeleting()) await this.sharing.retainDeparted({ id });
      const result = await softDeleteExplainer(
        this.sync,
        this.isDeleting() ? undefined : readExplainerSummary(this.sqlite, id),
      );
      if (result.ok) await this.sharing.flush();
      return result;
    });
  }

  recover(input: RecoverExplainer): Promise<ExplainerResult<ExplainerSummary>> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      return recoverExplainer(
        this.sync,
        this.isDeleting() ? undefined : readExplainerSummary(this.sqlite, input.id),
        input,
      );
    });
  }

  alarm(accountId: string): Promise<void> {
    return this.exclusive(async () => {
      const now = Date.now();
      const due = this.sync.dueAlarms(now);
      if (due.some(({ owner }) => owner === STAGED_CONTENT_ALARM)) {
        await cleanStagedContent(this.sqlite, this.content);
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
      const sharingPending =
        due.some(({ owner }) => owner === SHARE_PROJECTION_ALARM) && (await this.sharing.flush());
      const publicPending =
        !this.isDeleting() &&
        due.some(({ owner }) => owner === PUBLIC_LINK_ALARM) &&
        (await this.publicLinks.flush());
      await this.sync.processAlarms(now, due, ({ owner }) => {
        if (owner === PUBLIC_LINK_ALARM) return publicPending ? now + 30_000 : undefined;
        if (owner === DELETED_CONTENT_ALARM) return nextDeletion;
        if (owner === SEARCH_BACKFILL_ALARM && searchPending) return now + HOUR;
        return owner === SHARE_PROJECTION_ALARM && sharingPending ? now + 30_000 : undefined;
      });
    });
  }

  purge(accountId: string): Promise<void> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (!this.isDeleting()) this.sqlite.run("INSERT INTO explainer_lifecycle VALUES (1)");
      await cleanStagedContent(this.sqlite, this.content);
      await this.publicLinks.revokeAll();
      await this.sharing.retainDeparted({ accountPurge: true });
      await this.sharing.stopAll();
      await this.content.purgePrefix(`${accountId}/`);
      this.sqlite.transaction((tx) => {
        tx.run("DELETE FROM explainer_versions");
        tx.run("DELETE FROM explainer_summaries");
        this.sync.clearHistory(tx);
      });
      await this.sharing.retryAfterPurge();
      await this.sync.syncDurableAlarm();
    });
  }

  private current(id: string): ExplainerSummary | undefined {
    if (this.isDeleting()) return undefined;
    const summary = readExplainerSummary(this.sqlite, id);
    return summary?.deletedAt == null ? summary : undefined;
  }

  private isDeleting(): boolean {
    return this.sqlite.get("SELECT deleting FROM explainer_lifecycle") !== undefined;
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation);
    this.writes = result.catch(() => undefined);
    return result;
  }
}
