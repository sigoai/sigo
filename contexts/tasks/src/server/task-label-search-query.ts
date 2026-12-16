import { compareMatchTiers, matchText, prepareQuery } from "@sigo/commands";
import { WorkspaceStoreError, type WorkspaceQueryContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { isCanonicalTaskLabel } from "../contract/task-labels.ts";
import { buildTaskLabelIndex } from "../domain/task-label-filter.ts";
import { taskLabelSearchQuerySchema, type WorkspaceLabelSearchHit } from "../task-label-search.ts";
import { TASK_SEARCH_RESULT_LIMIT } from "../task-search.ts";
import { readTaskLabelGroups, readTaskLabels } from "./task-label-records.ts";

const countRowSchema = z.object({ labelId: z.string(), count: z.number().int().nonnegative() });

export function compareTaskLabelHits(
  a: WorkspaceLabelSearchHit,
  b: WorkspaceLabelSearchHit,
): number {
  return (
    compareMatchTiers(a.tier, b.tier) ||
    b.score - a.score ||
    a.name.localeCompare(b.name) ||
    a.labelId.localeCompare(b.labelId)
  );
}

export function handleSearchTaskLabelsQuery(
  ctx: WorkspaceQueryContext,
  raw: unknown,
): WorkspaceLabelSearchHit[] {
  const parsed = taskLabelSearchQuerySchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label search.");
  const query = prepareQuery(parsed.data);
  const labels = readTaskLabels(ctx.store);
  const groups = new Map(readTaskLabelGroups(ctx.store).map(({ id, name }) => [id, name]));
  const matches: WorkspaceLabelSearchHit[] = [];
  for (const label of labels) {
    if (!isCanonicalTaskLabel(label) || label.archivedAt !== null) continue;
    const groupName = label.groupId === null ? undefined : groups.get(label.groupId);
    const match =
      matchText(query, label.name) ?? (groupName ? matchText(query, groupName) : undefined);
    if (match)
      matches.push({
        labelId: label.id,
        name: label.name,
        color: label.color,
        ...(groupName !== undefined && { groupName }),
        openCount: 0,
        tier: match.tier,
        score: match.score,
      });
  }
  const hits = matches.sort(compareTaskLabelHits).slice(0, TASK_SEARCH_RESULT_LIMIT);
  if (hits.length === 0) return hits;

  const targets = new Set(hits.map(({ labelId }) => labelId));
  const aliases = [...buildTaskLabelIndex(labels)].flatMap(([id, label]) =>
    targets.has(label.id) ? [[id, label.id]] : [],
  );
  const counts = new Map(
    ctx.store
      .all(
        `SELECT source.value ->> 1 AS labelId, COUNT(DISTINCT assignment.task_id) AS count
      FROM json_each(?) AS source
      JOIN task_label_assignments AS assignment ON assignment.label_id = source.value ->> 0
      JOIN tasks AS task ON task.id = assignment.task_id
      LEFT JOIN task_statuses AS status ON status.id = task.status_id
      WHERE task.deleted_at IS NULL AND (status.category IS NULL OR status.category NOT IN ('completed', 'canceled'))
      GROUP BY labelId`,
        JSON.stringify(aliases),
      )
      .map((row) => {
        const { labelId, count } = countRowSchema.parse(row);
        return [labelId, count];
      }),
  );
  for (const hit of hits) hit.openCount = counts.get(hit.labelId) ?? 0;
  return hits;
}
