import {
  compareMatches,
  foldText,
  matchedLabels,
  matchItem,
  prepareQuery,
  type PreparedQuery,
} from "@sigo/commands";
import { WorkspaceStoreError, type WorkspaceQueryContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { TaskLabelRow } from "../contract/task-labels.ts";
import { formatTaskIdentifier } from "../domain/identifier.ts";
import { buildTaskLabelIndex } from "../domain/task-label-filter.ts";
import { resolveTaskLabels } from "../domain/task-labels.ts";
import { taskPaletteTitle } from "../palette-items.ts";
import {
  searchTasksInputSchema,
  type SearchTasksResult,
  type WorkspaceTaskHit,
} from "../task-search.ts";
import { readTaskLabels } from "./task-label-records.ts";

// `tasks.search` inside one Workspace's `WorkspaceStore` (SIGO-742): matches live Tasks with the Command palette
// matcher on the same text and labels as a local Task Palette item, so local and remote agree on what matches.
// Reads Task and parent titles and identifiers for navigation, and never a description.

const searchRowSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  parent_number: z.number().int().positive().nullable(),
  parent_title: z.string().nullable(),
});

/** Best hit first: match tier, then match score, then Task number. */
export function compareTaskHits(
  a: Pick<WorkspaceTaskHit, "tier" | "score" | "number" | "labels">,
  b: Pick<WorkspaceTaskHit, "tier" | "score" | "number" | "labels">,
): number {
  return (
    Number(a.labels !== undefined) - Number(b.labels !== undefined) ||
    compareMatches(a, b) ||
    a.number - b.number
  );
}

const assignmentRowSchema = z.object({ taskId: z.string(), labelId: z.string() });

/** The labels of each Task whose name holds a word of the query. No other label can help to find one. */
function readLabelsWithWords(
  ctx: WorkspaceQueryContext,
  query: PreparedQuery,
): (taskId: string) => TaskLabelRow[] {
  const labels = buildTaskLabelIndex(readTaskLabels(ctx.store));
  const withWords = [...labels].flatMap(([id, { name }]) => {
    const folded = foldText(name);
    return query.words.some((word) => folded.includes(word)) ? [id] : [];
  });
  const idsByTask = new Map<string, string[]>();
  if (withWords.length > 0)
    for (const raw of ctx.store.all(
      `SELECT task_id AS taskId, label_id AS labelId FROM task_label_assignments
       WHERE label_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(withWords),
    )) {
      const { taskId, labelId } = assignmentRowSchema.parse(raw);
      const ids = idsByTask.get(taskId);
      if (ids) ids.push(labelId);
      else idsByTask.set(taskId, [labelId]);
    }
  return (taskId) => resolveTaskLabels(idsByTask.get(taskId) ?? [], labels);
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
  const labelsOf = readLabelsWithWords(ctx, query);
  const hits: WorkspaceTaskHit[] = [];
  for (const raw of ctx.store.all(
    `SELECT task.id, task.number, task.title, parent.number AS parent_number, parent.title AS parent_title
     FROM tasks AS task
     LEFT JOIN tasks AS parent ON parent.id = task.parent_task_id AND parent.deleted_at IS NULL
     WHERE task.deleted_at IS NULL`,
  )) {
    const row = searchRowSchema.parse(raw);
    const identifier = formatTaskIdentifier(ctx.workspaceKey, row.number);
    const item = {
      title: taskPaletteTitle(identifier, row.title),
      wordMatch: { labels: labelsOf(row.id) },
    };
    const match = matchItem(query, item);
    if (!match) continue;
    const labels = matchedLabels(item, match).map(({ name, color }) => ({ name, color }));
    hits.push({
      taskId: row.id,
      number: row.number,
      identifier,
      title: row.title,
      ...(row.parent_number !== null &&
        row.parent_title !== null && {
          parent: {
            title: row.parent_title,
            identifier: formatTaskIdentifier(ctx.workspaceKey, row.parent_number),
          },
        }),
      ...(labels.length > 0 && { labels }),
      // Deployed Workers know no tier for a label. `labels` says it, and sorts the hit last.
      tier: match.tier === "label" ? "fuzzy" : match.tier,
      score: match.score,
    });
  }
  return { hits: hits.sort(compareTaskHits).slice(0, parsed.data.limit) };
}
