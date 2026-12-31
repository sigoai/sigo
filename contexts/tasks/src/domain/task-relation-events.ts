import { z } from "zod";

import {
  TASK_RELATION_PHRASES,
  TASK_RELATION_SIDES,
  type TaskRelationSide,
} from "./task-relations.ts";

// What the Activity of a Task says about its relations (Design Decision 0072).

const taskRelationEventEntrySchema: z.ZodObject<{
  side: z.ZodType<TaskRelationSide>;
  id: z.ZodString;
  identifier: z.ZodString;
  title: z.ZodString;
}> = z.object({
  side: z.enum(TASK_RELATION_SIDES),
  id: z.string().min(1),
  identifier: z.string(),
  title: z.string(),
});
export const taskRelationsEventPayloadSchema: z.ZodObject<{
  addedRelations: z.ZodArray<typeof taskRelationEventEntrySchema>;
  removedRelations: z.ZodArray<typeof taskRelationEventEntrySchema>;
}> = z.object({
  addedRelations: z.array(taskRelationEventEntrySchema),
  removedRelations: z.array(taskRelationEventEntrySchema),
});
export type TaskRelationsEventPayload = z.infer<typeof taskRelationsEventPayloadSchema>;

/** "marked it as blocked by PAY-39 and PAY-40", then what was taken away. */
export function formatRelationChanges({
  addedRelations,
  removedRelations,
}: TaskRelationsEventPayload): string {
  const list = new Intl.ListFormat("en");
  const phrases = (relations: typeof addedRelations) =>
    TASK_RELATION_SIDES.flatMap((side) => {
      const identifiers = relations.flatMap((entry) =>
        entry.side === side ? entry.identifier : [],
      );
      return identifiers.length > 0
        ? `${TASK_RELATION_PHRASES[side]} ${list.format(identifiers)}`
        : [];
    });
  const added = phrases(addedRelations);
  const removed = phrases(removedRelations);
  return [
    ...(added.length > 0 ? [`marked it as ${list.format(added)}`] : []),
    ...(removed.length > 0 ? [`marked it as no longer ${list.format(removed)}`] : []),
  ].join(", ");
}
