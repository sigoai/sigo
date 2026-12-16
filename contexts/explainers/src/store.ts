import type { SqliteStore } from "@sigo/sqlite-store";
import { SyncStore, type SyncPullResult, type SyncStoreOptions } from "@sigo/sync-store";

import { EXPLAINER_PUBLIC_REQUEST_COLLECTION } from "./agent-access-contract.ts";
import {
  explainerAgentAccessMigrations,
  listPublicRequests,
  readPublicRequest,
} from "./agent-access-store.ts";
import { ExplainerAgentAccess } from "./agent-access.ts";
import {
  EXPLAINER_COLLECTION,
  EXPLAINER_FOLLOW_UP_INBOX_COLLECTION,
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
import {
  ExplainerFollowUps,
  followUpMigrations,
  listFollowUpInboxItems,
} from "./follow-up-store.ts";
import type { PublicLinkCommand, PublicLinkValue } from "./public-link-contract.ts";
import {
  ExplainerPublicLinks,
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
  type ExplainerShareProjection,
} from "./share-store.ts";
import { processExplainerAlarms } from "./store-alarms.ts";
import { markExplainerUsed, recoverExplainer, softDeleteExplainer } from "./store-lifecycle.ts";
import { readExplainerThumbnail, type ExplainerRenderer } from "./store-preview.ts";
import {
  cleanStagedContent,
  commitExplainerPublication,
  type ExplainerContent,
} from "./store-publication.ts";
import { readExplainerHistory, readExplainerVersion } from "./store-retention.ts";
import {
  explainerMigrations,
  readExplainerList,
  readExplainerSummaries,
  readExplainerSummary,
} from "./store-schema.ts";
import {
  explainerSearchMigrations,
  fillExplainerSearchIndex,
  searchExplainers,
} from "./store-search.ts";
import { ExplainerSourceComparisons } from "./store-source-comparison.ts";
import type { ExplainerWorkspaceCopyPort } from "./store-workspace-copy.ts";

type ExplainerResultPromise<T> = Promise<ExplainerResult<T>>;

export class ExplainerKernel {
  private readonly sync: SyncStore;
  private readonly sqlite: SqliteStore;
  private readonly content: ExplainerContent;
  private readonly render: ExplainerRenderer | undefined;
  private readonly publicationBudget: ((accountId: string) => Promise<number>) | undefined;
  private readonly publicLinks: ExplainerPublicLinks;
  readonly sharing: ExplainerSharing;
  readonly followUps: ExplainerFollowUps;
  readonly agentAccess: ExplainerAgentAccess;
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
        explainerAgentAccessMigrations,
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
    this.agentAccess = new ExplainerAgentAccess({
      sqlite: this.sqlite,
      sync: this.sync,
      current: (id) => this.current(id),
      isDeleting: () => this.isDeleting(),
      exclusive: (operation) => this.exclusive(operation),
      version: (key, days) => this.version(key, days),
      sourceChanges: (key, days) => this.sourceComparisons.read(key, days)?.changes.length ?? null,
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
      await fillExplainerSearchIndex(this.sqlite, this.sync, this.content);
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
          { collection: EXPLAINER_PUBLIC_REQUEST_COLLECTION, items: listPublicRequests(tx) },
          { collection: EXPLAINER_FOLLOW_UP_INBOX_COLLECTION, items: listFollowUpInboxItems(tx) },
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
      if (!command) return this.publicLinks.status(id, summary.version);
      const pending = readPublicRequest(this.sqlite, id);
      const requestId = pending?.version === summary.version ? pending.requestId : null;
      if (
        (command.action === "review" || command.action === "approve") &&
        command.request &&
        (command.request.requestId !== requestId || command.request.version !== summary.version)
      )
        return { ok: false, code: "VERSION_CONFLICT" };
      return this.publicLinks.change(id, summary.version, command, name, requestId);
    });
  }

  takeDownPublicLink(input: PublicRemovalCommand): Promise<PublicRemovalReceipt | null> {
    return this.exclusive(() => {
      this.sync.ensureMigrated();
      return this.publicLinks.takeDown(input.id, input.decisionId, input.reportedSlug);
    });
  }

  delete(id: string, version?: number): ExplainerResultPromise<ExplainerSummary> {
    return this.exclusive(async () => {
      this.sync.ensureMigrated();
      if (version !== undefined && this.current(id)?.version !== version)
        return { ok: false, code: "VERSION_CONFLICT" };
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
    return this.exclusive(() =>
      processExplainerAlarms({
        accountId,
        sync: this.sync,
        sqlite: this.sqlite,
        content: this.content,
        sharing: this.sharing,
        publicLinks: this.publicLinks,
        isDeleting: () => this.isDeleting(),
      }),
    );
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
