import type { SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";

import { PUBLIC_LINK_ALARM, type ExplainerPublicLinks } from "./public-link-store.ts";
import { SHARE_PROJECTION_ALARM, type ExplainerSharing } from "./share-store.ts";
import { DELETED_CONTENT_ALARM } from "./store-lifecycle.ts";
import {
  cleanStagedContent,
  STAGED_CONTENT_ALARM,
  type ExplainerContent,
} from "./store-publication.ts";
import { purgeExpiredExplainers } from "./store-retention.ts";
import { backfillExplainerSearch, SEARCH_BACKFILL_ALARM } from "./store-search.ts";

const HOUR = 60 * 60 * 1000;

interface Options {
  accountId: string;
  sync: SyncStore;
  sqlite: SqliteStore;
  content: ExplainerContent;
  sharing: ExplainerSharing;
  publicLinks: ExplainerPublicLinks;
  isDeleting: () => boolean;
}

export async function processExplainerAlarms({
  accountId,
  sync,
  sqlite,
  content,
  sharing,
  publicLinks,
  isDeleting,
}: Options): Promise<void> {
  const now = Date.now();
  const due = sync.dueAlarms(now);
  if (due.some(({ owner }) => owner === STAGED_CONTENT_ALARM)) {
    await cleanStagedContent(sqlite, content);
  }
  let nextDeletion: number | undefined;
  if (due.some(({ owner }) => owner === DELETED_CONTENT_ALARM)) {
    nextDeletion = await purgeExpiredExplainers(sqlite, sync, content, accountId, now);
  }
  const searchPending =
    due.some(({ owner }) => owner === SEARCH_BACKFILL_ALARM) &&
    (await backfillExplainerSearch(sqlite, (key) => content.get(key)));
  const sharingPending =
    due.some(({ owner }) => owner === SHARE_PROJECTION_ALARM) && (await sharing.flush());
  const publicPending =
    !isDeleting() &&
    due.some(({ owner }) => owner === PUBLIC_LINK_ALARM) &&
    (await publicLinks.flush());
  await sync.processAlarms(now, due, ({ owner }) => {
    if (owner === PUBLIC_LINK_ALARM) return publicPending ? now + 30_000 : undefined;
    if (owner === DELETED_CONTENT_ALARM) return nextDeletion;
    if (owner === SEARCH_BACKFILL_ALARM && searchPending) return now + HOUR;
    return owner === SHARE_PROJECTION_ALARM && sharingPending ? now + 30_000 : undefined;
  });
}

export async function purgeExplainerAccount({
  accountId,
  sync,
  sqlite,
  content,
  sharing,
  publicLinks,
  isDeleting,
}: Options): Promise<void> {
  sync.ensureMigrated();
  if (!isDeleting()) sqlite.run("INSERT INTO explainer_lifecycle VALUES (1)");
  await cleanStagedContent(sqlite, content);
  await publicLinks.revokeAll();
  await sharing.retainDeparted({ accountPurge: true });
  await sharing.stopAll();
  await content.purgePrefix(`${accountId}/`);
  sqlite.transaction((tx) => {
    tx.run("DELETE FROM explainer_versions");
    tx.run("DELETE FROM explainer_summaries");
    sync.clearHistory(tx);
  });
  await sharing.retryAfterPurge();
  await sync.syncDurableAlarm();
}
