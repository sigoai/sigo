import { z } from "zod";

export const PROJECT_EVENTS_COLLECTION = "project_events";

const projectEventKinds = [
  "decision_added",
  "decision_updated",
  "decision_taken_back",
  "decision_restored",
  "evidence_added",
  "evidence_removed",
  "outcome_met",
  "outcome_reopened",
  "outcome_updated",
  "outcome_moved",
  "outcome_deleted",
  "outcome_added",
  "status",
  "lead",
  "target_date",
  "name",
  "goal",
  "repositories",
  "deleted",
  "restored",
] as const;

type ProjectEventDetails =
  | { kind: "move"; from: number; to: number }
  | {
      kind: "lead";
      fromName: string | null;
      toName: string | null;
      reason?: "removed" | "demoted" | undefined;
    };

const eventDetails: z.ZodType<ProjectEventDetails> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), from: z.int().positive(), to: z.int().positive() }),
  z.object({
    kind: z.literal("lead"),
    fromName: z.string().nullable(),
    toName: z.string().nullable(),
    reason: z.enum(["removed", "demoted"]).optional(),
  }),
]);

export type ProjectEvent = {
  id: string;
  projectId: string;
  kind: (typeof projectEventKinds)[number];
  actorAccountId: string | null;
  actorName: string | null;
  /** Historical labels are optional on rows recorded before the details migration. */
  details?: ProjectEventDetails | undefined;
  fromValue: string | null;
  toValue: string | null;
  createdAt: number;
  /** Orders Project events committed in the same millisecond. */
  ordinal?: number | undefined;
};

export const projectEventSchema: z.ZodType<ProjectEvent> = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  kind: z.enum(projectEventKinds),
  details: eventDetails.optional(),
  actorAccountId: z.string().min(1).max(128).nullable(),
  actorName: z.string().nullable(),
  fromValue: z.string().nullable(),
  toValue: z.string().nullable(),
  createdAt: z.number().int().nonnegative(),
  ordinal: z.number().int().nonnegative().optional(),
});
