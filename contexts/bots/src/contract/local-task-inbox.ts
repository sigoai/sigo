import { z } from "zod";

/** What a Local Task asks its owner. */
export type LocalTaskWait = "review" | "failure" | "kept_worktree" | "question" | "guardrail";

/** A Local Task that waits for its owner. The Bot list has the name and picture of the Bot. */
export interface LocalTaskInboxEntry {
  readonly taskId: string;
  /** Empty when the computer owner supervises this Task. */
  readonly botId: string;
  readonly title: string;
  readonly waitsFor: LocalTaskWait;
  readonly since: number;
}

export const localTaskInboxEntrySchema: z.ZodType<LocalTaskInboxEntry> = z.object({
  taskId: z.string().min(1).max(128),
  botId: z.string().max(64),
  title: z.string(),
  waitsFor: z.enum(["review", "failure", "kept_worktree", "question", "guardrail"]),
  since: z.number().int(),
});
