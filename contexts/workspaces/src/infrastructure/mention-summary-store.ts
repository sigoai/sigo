import { and, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  waitingMentionSchema,
  waitingSummarySchema,
  workspaceColorSchema,
  type WaitingSummary,
  type WorkspaceInboxWaiting,
} from "../contract.ts";
import type { AccountInboxDeps } from "./inbox-types.ts";
import { workspaceMemberships, workspaceMentionSummaries, workspaces } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// The copy of who waits for whom that the account Inbox reads (ADR-0112). It names no person and no
// Workspace: both are looked up when somebody asks, so they are right without a write.

/**
 * Replaces the summaries of these people. Somebody who is no member, or whose Workspace was deleted, gets
 * none: that write may arrive after the row was removed.
 */
export async function writeMentionSummaries(
  db: WorkspacesDatabase,
  workspaceId: string,
  summaries: readonly {
    readonly accountId: string;
    readonly revision: number;
    readonly waiting: WaitingSummary | null;
  }[],
): Promise<void> {
  const [first, ...rest] = summaries.map(({ accountId, revision, waiting }) =>
    db
      .insert(workspaceMentionSummaries)
      .select(
        db
          .select({
            workspaceId: workspaceMemberships.workspaceId,
            accountId: workspaceMemberships.accountId,
            revision: sql`${revision}`.as("revision"),
            mention: sql`${waiting && JSON.stringify(waiting)}`.as("mention"),
          })
          .from(workspaceMemberships)
          .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
          .where(
            and(
              eq(workspaceMemberships.workspaceId, workspaceId),
              eq(workspaceMemberships.accountId, accountId),
              isNull(workspaces.deletedAt),
            ),
          ),
      )
      .onConflictDoUpdate({
        target: [workspaceMentionSummaries.workspaceId, workspaceMentionSummaries.accountId],
        set: { revision, mention: waiting && JSON.stringify(waiting) },
        setWhere: lte(workspaceMentionSummaries.revision, revision),
      }),
  );
  if (first) await db.batch([first, ...rest]);
}

/**
 * For the batch that deletes a Workspace: what it says about people goes at once, if it was deleted. Its
 * store publishes it again when it is restored.
 */
export function forgetMentionsOfDeleted(
  db: WorkspacesDatabase,
  workspaceId: string,
): BatchItem<"sqlite"> {
  const deleted = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), isNotNull(workspaces.deletedAt)));
  return db
    .delete(workspaceMentionSummaries)
    .where(inArray(workspaceMentionSummaries.workspaceId, deleted));
}

function taskDisplay(task: { id: string; title: string; number: number }, key: string) {
  return { kind: "task" as const, id: task.id, title: task.title, key: `${key}-${task.number}` };
}

/** Who waits for this person, the longest wait first. */
export async function listWaiting(
  db: WorkspacesDatabase,
  { memberProfiles: profiles, refreshMentionSummary }: AccountInboxDeps,
  accountId: string,
): Promise<{ groups: WorkspaceInboxWaiting[]; complete: boolean }> {
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      key: workspaces.key,
      color: workspaces.color,
      mention: workspaceMentionSummaries.mention,
    })
    .from(workspaceMentionSummaries)
    .innerJoin(
      workspaceMemberships,
      and(
        eq(workspaceMemberships.workspaceId, workspaceMentionSummaries.workspaceId),
        eq(workspaceMemberships.accountId, workspaceMentionSummaries.accountId),
        eq(workspaceMemberships.paused, 0),
      ),
    )
    .innerJoin(workspaces, eq(workspaces.id, workspaceMentionSummaries.workspaceId))
    .where(
      and(
        eq(workspaceMentionSummaries.accountId, accountId),
        isNotNull(workspaceMentionSummaries.mention),
        isNull(workspaces.deletedAt),
      ),
    );
  if (rows.length === 0) return { groups: [], complete: true };
  // The Inbox may be the first reader after an upgrade. Wake only stores with
  // unreadable summaries and let their alarms republish from authoritative rows.
  const repairs: Promise<void>[] = [];
  let complete = true;
  const waiting = rows.flatMap(({ mention, ...workspace }) => {
    let value: unknown;
    try {
      value = JSON.parse(mention ?? "null");
    } catch {
      // Invalid JSON is also a cache miss.
    }
    const parsed = waitingSummarySchema.safeParse(value);
    if (parsed.success && parsed.data.items.length === Math.min(parsed.data.total, 50)) {
      return [{ workspace, summary: parsed.data }];
    }
    complete = false;
    if (refreshMentionSummary) repairs.push(refreshMentionSummary(workspace.id, accountId));
    // Old single-mention copies can still supply the desktop card while the store republishes.
    const legacy = waitingMentionSchema.safeParse(value);
    return legacy.success ? [{ workspace, summary: { total: 1, items: [legacy.data] } }] : [];
  });
  // A store outage must not hide other Workspaces. The next read retries it.
  if (repairs.length) await Promise.allSettled(repairs);
  if (waiting.length === 0) return { groups: [], complete };
  const actorIds = waiting.flatMap(({ summary }) => summary.items.map(({ actorId }) => actorId));
  const people = await profiles([...new Set(actorIds)]);
  const nameById = new Map(people.map(({ id, name }) => [id, name]));
  const groups = waiting
    .map(({ workspace: { id, name, key, color }, summary }) => {
      const workspace = { id, name, color: workspaceColorSchema.parse(color) };
      return {
        workspace,
        total: summary.total,
        items: summary.items.map((item) => {
          const { subject, actorId } = item;
          const shared = {
            workspace,
            actorName: nameById.get(actorId) ?? null,
            via: item.via,
            at: item.at,
            since: item.since,
          };
          if (item.commentId === null) {
            return {
              ...shared,
              reason: "assignment" as const,
              subject: taskDisplay(item.subject, key),
              commentId: null,
              excerpt: "" as const,
            };
          }
          return {
            ...shared,
            reason: "mention" as const,
            subject: subject.kind === "task" ? taskDisplay(subject, key) : subject,
            commentId: item.commentId,
            excerpt: item.excerpt,
          };
        }),
      };
    })
    .sort((a, b) => (a.items[0]?.since ?? 0) - (b.items[0]?.since ?? 0));
  return { groups, complete };
}
