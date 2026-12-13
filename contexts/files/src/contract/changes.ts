import { z } from "zod";

import { validateRelativePath } from "./paths.ts";
import {
  filesWatchResumeSchema,
  filesWatchStartedSchema,
  type FilesWatchResume,
  type FilesWatchStarted,
} from "./resume.ts";

// Working-tree change wire schemas and throttling constants (ADR-0038, Decision 0081, SIGO-422).

/** Server-side deadline in milliseconds for computing working-tree status + numstat (ADR-0038). */
export const FILES_CHANGES_DEADLINE_MS: number = 10_000;
/** Trailing debounce in milliseconds on filesystem watch events before recomputing status (ADR-0038). */
export const FILES_CHANGES_DEBOUNCE_MS: number = 300;
/** Minimum interval in milliseconds between status runs for the same Files root (ADR-0038). */
export const FILES_CHANGES_MIN_INTERVAL_MS: number = 1_000;
/** Maximum changed file entries transmitted in one working-tree snapshot. */
export const FILES_CHANGES_MAX_ENTRIES: number = 20_000;
/** Maximum concurrent active working-tree change subscriptions per Files channel session. */
export const FILES_MAX_ACTIVE_CHANGES: number = 16;

export type FilesChangeStatus = "added" | "modified" | "deleted";

export const filesChangeStatusSchema: z.ZodType<FilesChangeStatus> = z.enum([
  "added",
  "modified",
  "deleted",
]);

export type FilesChangesUnavailableReason = "timeout" | "failed";

export const filesChangesUnavailableReasonSchema: z.ZodType<FilesChangesUnavailableReason> = z.enum(
  ["timeout", "failed"],
);

const nonEmptyChangeRelativePathSchema: z.ZodType<string> = z
  .string()
  .min(1)
  .superRefine((value, ctx) => {
    const checked = validateRelativePath(value);
    if (!checked.ok) {
      ctx.addIssue({ code: "custom", message: checked.reason });
    }
  });

const nonNegativeIntSchema: z.ZodType<number> = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

export interface FilesChangeEntry {
  readonly path: string;
  readonly status: FilesChangeStatus;
  /** True for untracked files (`?` in porcelain v2), distinct from staged additions. */
  readonly untracked?: boolean | undefined;
  /** Lines added relative to HEAD (`null` when binary or uncounted). */
  readonly added: number | null;
  /** Lines removed relative to HEAD (`null` when binary or uncounted). */
  readonly removed: number | null;
  /** True when Git reported binary (`-\t-`) or NUL bytes were detected in an untracked file. */
  readonly binary?: boolean | undefined;
}

export const filesChangeEntrySchema: z.ZodType<FilesChangeEntry> = z.strictObject({
  path: nonEmptyChangeRelativePathSchema,
  status: filesChangeStatusSchema,
  untracked: z.boolean().optional(),
  added: nonNegativeIntSchema.nullable(),
  removed: nonNegativeIntSchema.nullable(),
  binary: z.boolean().optional(),
});

export interface FilesChangesSummary {
  readonly fileCount: number;
  readonly added: number;
  readonly removed: number;
}

export const filesChangesSummarySchema: z.ZodType<FilesChangesSummary> = z.strictObject({
  fileCount: nonNegativeIntSchema,
  added: nonNegativeIntSchema,
  removed: nonNegativeIntSchema,
});

const requestIdSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const rootHandleSchema = z.string().min(1).max(128);

export interface FilesChangesSnapshot {
  readonly root: string;
  readonly isGitRepo: boolean;
  readonly entries: readonly FilesChangeEntry[];
  readonly summary: FilesChangesSummary;
  readonly truncated?: boolean | undefined;
  /** True when the latest refresh timed out or failed; `entries` and `summary` preserve the previous result. */
  readonly unavailable: boolean;
  readonly unavailableReason?: FilesChangesUnavailableReason | undefined;
}

export const filesChangesSnapshotSchema: z.ZodType<FilesChangesSnapshot> = z.strictObject({
  root: rootHandleSchema,
  isGitRepo: z.boolean(),
  entries: z.array(filesChangeEntrySchema).max(FILES_CHANGES_MAX_ENTRIES),
  summary: filesChangesSummarySchema,
  truncated: z.boolean().optional(),
  unavailable: z.boolean(),
  unavailableReason: filesChangesUnavailableReasonSchema.optional(),
});

export type FilesChangesWatchRequest = {
  readonly id: number;
  readonly op: "changes.watch";
  readonly root: string;
  readonly resume?: FilesWatchResume | undefined;
};

export type FilesChangesWatchOkResponse = {
  readonly id: number;
  readonly op: "changes.watch.ok";
  readonly root: string;
  readonly resume?: FilesWatchStarted | undefined;
};

export type FilesChangesEventResponse = {
  readonly id: number;
  readonly op: "changes.event";
  readonly root: string;
  readonly seq: number;
  readonly snapshot: FilesChangesSnapshot;
};

export const filesChangesWatchRequestSchema: z.ZodType<FilesChangesWatchRequest> = z.strictObject({
  id: requestIdSchema,
  op: z.literal("changes.watch"),
  root: rootHandleSchema,
  resume: filesWatchResumeSchema.optional(),
});

export const filesChangesWatchOkResponseSchema: z.ZodType<FilesChangesWatchOkResponse> =
  z.strictObject({
    id: requestIdSchema,
    op: z.literal("changes.watch.ok"),
    root: rootHandleSchema,
    resume: filesWatchStartedSchema.optional(),
  });

export const filesChangesEventResponseSchema: z.ZodType<FilesChangesEventResponse> = z.strictObject(
  {
    id: requestIdSchema,
    op: z.literal("changes.event"),
    root: rootHandleSchema,
    seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    snapshot: filesChangesSnapshotSchema,
  },
);
