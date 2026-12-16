import { z } from "zod";

import type { ExplainerStore } from "./explainer-store.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

const membershipSchema = z.object({
  role: z.enum(["owner", "member", "guest"]).nullable(),
  generation: z.number().int().nonnegative(),
  departureName: z.string().nullable(),
  profileName: z.string().nullable(),
  ownerId: z.string(),
  deleting: z.union([z.literal(0), z.literal(1)]),
  deletedAt: z.number().nullable(),
});

export async function explainerWorkspaceMembership(
  db: D1Database,
  accountId: string,
  workspaceId: string,
  shareGeneration: number,
) {
  const row = await db
    .prepare(`
    SELECT w.owner_account_id AS ownerId, w.deleted_at AS deletedAt,
      a.name AS profileName, COALESCE(a.deleting, 0) AS deleting, m.role,
      COALESCE((
        SELECT MAX(d.generation) FROM workspace_explainer_departures d
        WHERE d.workspace_id = w.id AND d.account_id = ?
      ), 0) AS generation,
      (
        SELECT d.author_name FROM workspace_explainer_departures d
        WHERE d.workspace_id = w.id AND d.account_id = ? AND d.generation > ?
        ORDER BY d.generation LIMIT 1
      ) AS departureName
    FROM workspaces w
    LEFT JOIN accounts a ON a.id = ?
    LEFT JOIN workspace_memberships m ON m.workspace_id = w.id AND m.account_id = a.id
    WHERE w.id = ?
  `)
    .bind(accountId, accountId, shareGeneration, accountId, workspaceId)
    .first();
  return row ? membershipSchema.parse(row) : null;
}

const departureSchema = z.object({
  generation: z.number().int().positive(),
  workspaceId: z.string(),
  accountId: z.string(),
});

export async function sweepExplainerDepartures(
  db: D1Database,
  explainers: DurableObjectNamespace<ExplainerStore>,
): Promise<void> {
  const { results } = await db
    .prepare(`
    SELECT generation, workspace_id AS workspaceId, account_id AS accountId
    FROM workspace_explainer_departures WHERE due_at <= ? ORDER BY due_at, generation LIMIT 32
  `)
    .bind(Date.now())
    .all();
  await Promise.allSettled(
    results.map(async (raw) => {
      const { generation, workspaceId, accountId } = departureSchema.parse(raw);
      try {
        await explainers.getByName(accountId).retainDepartedShares(workspaceId);
        await db
          .prepare(`
        UPDATE workspace_explainer_departures SET due_at = NULL, author_name = NULL
        WHERE generation = ?
      `)
          .bind(generation)
          .run();
      } catch {
        // Leave the departure durable and give later rows a turn during the next sweep.
        await db
          .prepare("UPDATE workspace_explainer_departures SET due_at = ? WHERE generation = ?")
          .bind(Date.now() + 60_000, generation)
          .run();
      }
    }),
  );
}

export async function accountWorkspaceExplainerBytes(
  db: D1Database,
  workspaceStores: DurableObjectNamespace<WorkspaceStore>,
  accountId: string,
): Promise<number> {
  const { results } = await db
    .prepare(`
    SELECT id, roster_version AS rosterVersion FROM workspaces WHERE owner_account_id = ?
  `)
    .bind(accountId)
    .all();
  const workspaces = z
    .array(z.object({ id: z.string(), rosterVersion: z.number() }))
    .parse(results);
  const amounts = await Promise.all(
    workspaces.map(({ id, rosterVersion }) =>
      workspaceStores.getByName(id).explainerCopyBytes(id, accountId, rosterVersion),
    ),
  );
  return amounts.reduce((total, bytes) => total + bytes, 0);
}
