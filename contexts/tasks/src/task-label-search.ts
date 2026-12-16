import { normalizeQuery, type PaletteItem } from "@sigo/commands";
import { z } from "zod";

import { TASK_LABEL_COLORS, TASK_LABEL_NAME_LIMIT } from "./contract/task-labels.ts";
import { TASK_SEARCH_QUERY_MAX_LENGTH, TASK_SEARCH_RESULT_LIMIT } from "./task-search.ts";

export const OPEN_LABEL_TASKS_COMMAND = "open-label-tasks";
export const SEARCH_TASK_LABELS_QUERY = "tasks.searchLabels";
export const TASK_LABEL_SEARCH_PATH = "/v1/workspaces/tasks/labels/search";

export const taskLabelSearchQuerySchema: z.ZodType<string> = z
  .string()
  .transform(normalizeQuery)
  .pipe(z.string().min(1).max(TASK_SEARCH_QUERY_MAX_LENGTH));

const idSchema = z.string().min(1).max(64);
const workspaceLabelHitSchema: z.ZodObject<{
  labelId: z.ZodString;
  name: z.ZodString;
  color: z.ZodEnum<{ [Color in (typeof TASK_LABEL_COLORS)[number]]: Color }>;
  groupName: z.ZodOptional<z.ZodString>;
  openCount: z.ZodNumber;
  tier: z.ZodEnum<{
    exact: "exact";
    prefix: "prefix";
    "word-initial": "word-initial";
    fuzzy: "fuzzy";
  }>;
  score: z.ZodNumber;
}> = z.object({
  labelId: idSchema,
  name: z
    .string()
    .min(1)
    .max(TASK_LABEL_NAME_LIMIT * 2),
  color: z.enum(TASK_LABEL_COLORS),
  groupName: z.string().min(1).optional(),
  openCount: z.number().int().nonnegative(),
  tier: z.enum(["exact", "prefix", "word-initial", "fuzzy"]),
  score: z.number(),
});
export type WorkspaceLabelSearchHit = z.infer<typeof workspaceLabelHitSchema>;
export const workspaceLabelSearchResultSchema: z.ZodType<WorkspaceLabelSearchHit[]> = z
  .array(workspaceLabelHitSchema)
  .max(TASK_SEARCH_RESULT_LIMIT);

const taskLabelSearchHitSchema: z.ZodObject<
  Omit<typeof workspaceLabelHitSchema.shape, "tier" | "score"> & {
    workspaceId: z.ZodString;
    workspaceName: z.ZodString;
  }
> = workspaceLabelHitSchema.omit({ tier: true, score: true }).extend({
  workspaceId: idSchema,
  workspaceName: z.string(),
});
export type TaskLabelSearchHit = z.infer<typeof taskLabelSearchHitSchema>;
export const taskLabelSearchResponseSchema: z.ZodType<{ hits: TaskLabelSearchHit[] }> = z.object({
  hits: z.array(taskLabelSearchHitSchema).max(TASK_SEARCH_RESULT_LIMIT),
});

export function taskLabelPaletteItem(label: TaskLabelSearchHit): PaletteItem {
  return {
    ref: { kind: "label", workspaceId: label.workspaceId, labelId: label.labelId },
    title: label.name,
    subtitle: label.groupName ? label.workspaceName + " · " + label.groupName : label.workspaceName,
    accessories: { label: { color: label.color, openCount: label.openCount } },
    searchTerms: label.groupName ? [label.groupName] : [],
    primaryCommand: OPEN_LABEL_TASKS_COMMAND,
    enterable: false,
  };
}
