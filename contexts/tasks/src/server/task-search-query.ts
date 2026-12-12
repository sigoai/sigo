import { compareMatchTiers, matchText, prepareQuery } from "@sigo/commands";
import { WorkspaceStoreError, type WorkspaceQueryContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { formatTaskIdentifier } from "../domain/identifier.ts";
import { taskPaletteTitle } from "../palette-items.ts";
import {
  searchTasksInputSchema,
  type SearchTasksResult,
  type WorkspaceTaskHit,
} from "../task-search.ts";

// `tasks.search` inside one Workspace's `WorkspaceStore` (SIGO-742): matches live Tasks with the Command palette
// matcher on the same text a local Task Palette item shows (`PAY-41 Title`), so local and remote agree on what matches.
// Reads only id, number, and title; descriptions and comments never leave the store.

const searchRowSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
});

/** Best hit first: match tier, then match score, then Task number. */
export function compareTaskHits(
  a: Pick<WorkspaceTaskHit, "tier" | "score" | "number">,
  b: Pick<WorkspaceTaskHit, "tier" | "score" | "number">,
): number {
  return compareMatchTiers(a.tier, b.tier) || b.score - a.score || a.number - b.number;
}

export function handleSearchTasksQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): SearchTasksResult {
  const parsed = searchTasksInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid searchTasks query.");
  }
  const query = prepareQuery(parsed.data.query);
  const hits: WorkspaceTaskHit[] = [];
  for (const raw of ctx.store.all(
    "SELECT id, number, title FROM task_items WHERE deleted_at IS NULL",
  )) {
    const row = searchRowSchema.parse(raw);
    const identifier = formatTaskIdentifier(ctx.workspaceKey, row.number);
    const match = matchText(query, taskPaletteTitle(identifier, row.title));
    if (!match) continue;
    hits.push({
      taskId: row.id,
      number: row.number,
      identifier,
      title: row.title,
      tier: match.tier,
      score: match.score,
    });
  }
  return { hits: hits.sort(compareTaskHits).slice(0, parsed.data.limit) };
}
