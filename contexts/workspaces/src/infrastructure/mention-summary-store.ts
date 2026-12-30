import { and, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  waitingMentionSchema,
  workspaceColorSchema,
  type WaitingMention,
  type WorkspaceInboxMention,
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
    readonly mention: WaitingMention | null;
  }[],
): Promise<void> {
  const [first, ...rest] = summaries.map(({ accountId, revision, mention }) =>
    db
      .insert(workspaceMentionSummaries)
      .select(
        db
          .select({
            workspaceId: workspaceMemberships.workspaceId,
            accountId: workspaceMemberships.accountId,
            revision: sql`${revision}`.as("revision"),
            mention: sql`${mention && JSON.stringify(mention)}`.as("mention"),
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
        set: { revision, mention: mention && JSON.stringify(mention) },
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

/** Who waits for this person, one for each Workspace, the longest wait first. */
export async function listWaitingMentions(
  db: WorkspacesDatabase,
  { memberProfiles: profiles, refreshMentionSummary }: AccountInboxDeps,
  accountId: string,
): Promise<WorkspaceInboxMention[]> {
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
  if (rows.length === 0) return [];
  // The Inbox may be the first reader after an upgrade. Wake only stores with
  // unreadable summaries and let their alarms republish from authoritative rows.
  const repairs: Promise<void>[] = [];
  const waiting = rows.flatMap(({ mention, ...workspace }) => {
    let value: unknown;
    try {
      value = JSON.parse(mention ?? "null");
    } catch {
      // Invalid JSON is also a cache miss.
    }
    const parsed = waitingMentionSchema.safeParse(value);
    if (parsed.success) return [{ workspace, mention: parsed.data }];
    if (refreshMentionSummary) repairs.push(refreshMentionSummary(workspace.id, accountId));
    return [];
  });
  // A store outage must not hide other Workspaces. The next read retries it.
  if (repairs.length) await Promise.allSettled(repairs);
  if (!waiting.length) return [];
  const people = await profiles([...new Set(waiting.map(({ mention }) => mention.actorId))]);
  const nameById = new Map(people.map(({ id, name }) => [id, name]));
  return waiting
    .map(({ workspace: { id, name, key, color }, mention }) => ({
      workspace: { id, name, color: workspaceColorSchema.parse(color) },
      subject:
        mention.subject.kind === "task"
          ? {
              kind: "task" as const,
              id: mention.subject.id,
              title: mention.subject.title,
              key: `${key}-${mention.subject.number}`,
            }
          : mention.subject,
      commentId: mention.commentId,
      actorName: nameById.get(mention.actorId) ?? null,
      via: mention.via,
      excerpt: mention.excerpt,
      at: mention.at,
      since: mention.since,
    }))
    .sort((a, b) => a.since - b.since);
}
