import type { SyncStore, SyncWriteContext } from "@sigo/sync-store";

import { settlePublicRequest } from "./agent-access-store.ts";
import {
  EXPLAINER_COLLECTION,
  EXPLAINER_RETENTION_MS,
  type ExplainerSummary,
  type RecoverExplainer,
} from "./contract.ts";
import { emitExplainerFollowUpInboxVisibility } from "./follow-up-inbox.ts";
import type { ExplainerResult } from "./server.ts";
import { readExplainerShare, stopExplainerShare } from "./share-store.ts";

export const DELETED_CONTENT_ALARM = "deleted-content";

function emitSummary(system: SyncWriteContext, item: ExplainerSummary): void {
  system.emitChange({
    collection: EXPLAINER_COLLECTION,
    op: "upsert",
    entityId: item.id,
    payload: item,
  });
}

export function markExplainerUsed(
  system: SyncWriteContext,
  prior: ExplainerSummary,
  now: number,
): ExplainerSummary {
  const value = { ...prior, lastUsedAt: now };
  system.tx.run("UPDATE explainer_summaries SET last_used_at = ? WHERE id = ?", now, prior.id);
  emitSummary(system, value);
  return value;
}

export async function softDeleteExplainer(
  sync: SyncStore,
  prior: ExplainerSummary | undefined,
): Promise<ExplainerResult<ExplainerSummary>> {
  const now = Date.now();
  if (!prior || (prior.deletedAt != null && prior.deletedAt <= now - EXPLAINER_RETENTION_MS))
    return { ok: false, code: "NOT_FOUND" };
  if (prior.deletedAt != null) return { ok: true, value: prior };
  const value = { ...prior, deletedAt: now };
  await sync.write(now, (system) => {
    system.tx.run("UPDATE explainer_summaries SET deleted_at = ? WHERE id = ?", now, prior.id);
    settlePublicRequest(system, prior.id);
    emitExplainerFollowUpInboxVisibility(system, prior.id, false);
    const share = readExplainerShare(system.tx, prior.id);
    if (share) stopExplainerShare(system, prior.id, share);
    if (!sync.hasAlarm(DELETED_CONTENT_ALARM, system.tx))
      system.scheduleAlarm(DELETED_CONTENT_ALARM, now + EXPLAINER_RETENTION_MS);
    emitSummary(system, value);
  });
  return { ok: true, value };
}

export async function recoverExplainer(
  sync: SyncStore,
  prior: ExplainerSummary | undefined,
  { id, deletedAt }: RecoverExplainer,
): Promise<ExplainerResult<ExplainerSummary>> {
  const now = Date.now();
  if (!prior || (prior.deletedAt != null && prior.deletedAt <= now - EXPLAINER_RETENTION_MS))
    return { ok: false, code: "NOT_FOUND" };
  if (prior.deletedAt == null) return { ok: true, value: prior };
  if (prior.deletedAt !== deletedAt) return { ok: false, code: "DELETION_CONFLICT" };
  const value = { ...prior, lastUsedAt: now, deletedAt: null };
  await sync.write(now, (system) => {
    system.tx.run(
      "UPDATE explainer_summaries SET deleted_at = NULL, last_used_at = ? WHERE id = ?",
      now,
      id,
    );
    emitExplainerFollowUpInboxVisibility(system, id, true);
    emitSummary(system, value);
  });
  return { ok: true, value };
}
