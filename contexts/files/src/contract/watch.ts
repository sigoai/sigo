import { z } from "zod";

import { validateRelativePath } from "./paths.ts";
import {
  filesWatchResumeSchema,
  filesWatchStartedSchema,
  type FilesWatchResume,
  type FilesWatchStarted,
} from "./resume.ts";

// Watch operation wire schemas and helpers for the Files channel (ADR-0038, SIGO-423).

/** Maximum concurrent active root watch subscriptions per Files channel session. */
export const FILES_MAX_ACTIVE_WATCHES: number = 16;
/** Server-side coalescing window in milliseconds for batching rapid filesystem events. */
export const FILES_WATCH_COALESCE_MS: number = 75;
/** Maximum coalesced directory notices carried in a single `watch.event` frame. */
export const FILES_WATCH_MAX_DIRS_PER_EVENT: number = 512;
/** Maximum coalesced file changes carried in a single `watch.event` frame. */
export const FILES_WATCH_MAX_FILES_PER_EVENT: number = 2_000;
/** Duration in milliseconds an agent-write mark stays active after the last change to a file (ADR-0038). */
export const FILES_AGENT_WRITE_TTL_MS: number = 4_000;
/** Maximum active agent-write marks carried in a single `watch.event` frame. */
export const FILES_WATCH_MAX_AGENT_WRITES: number = 256;

export type FilesWatchEventKind = "create" | "update" | "delete";

export const filesWatchEventKindSchema: z.ZodType<FilesWatchEventKind> = z.enum([
  "create",
  "update",
  "delete",
]);

const watchRelativePathSchema: z.ZodType<string> = z.string().superRefine((value, ctx) => {
  const checked = validateRelativePath(value);
  if (!checked.ok) {
    ctx.addIssue({ code: "custom", message: checked.reason });
  }
});

const nonEmptyWatchRelativePathSchema: z.ZodType<string> = z
  .string()
  .min(1)
  .superRefine((value, ctx) => {
    const checked = validateRelativePath(value);
    if (!checked.ok) {
      ctx.addIssue({ code: "custom", message: checked.reason });
    }
  });

export interface FilesWatchFileChange {
  readonly path: string;
  readonly kind: FilesWatchEventKind;
}

export const filesWatchFileChangeSchema: z.ZodType<FilesWatchFileChange> = z.strictObject({
  path: nonEmptyWatchRelativePathSchema,
  kind: filesWatchEventKindSchema,
});

export interface FilesAgentWrite {
  readonly path: string;
  readonly agentName: string | null;
  readonly updatedAt: number;
  readonly expiresAt: number;
}

export const filesAgentWriteSchema: z.ZodType<FilesAgentWrite> = z.strictObject({
  path: nonEmptyWatchRelativePathSchema,
  agentName: z.string().min(1).max(128).nullable(),
  updatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  expiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

export interface FilesWatchEvent {
  readonly root: string;
  readonly seq: number;
  readonly dirs: readonly string[];
  readonly files: readonly FilesWatchFileChange[];
  readonly gitMetaChanged: boolean;
  readonly changesChanged: boolean;
  readonly branch?: string | null | undefined;
  readonly overflow?: boolean | undefined;
  readonly agentWrites?: readonly FilesAgentWrite[] | undefined;
}

export type FilesWatchRequest = {
  readonly id: number;
  readonly op: "watch";
  readonly root: string;
  readonly resume?: FilesWatchResume | undefined;
};

export type FilesWatchOkResponse = {
  readonly id: number;
  readonly op: "watch.ok";
  readonly root: string;
  readonly resume?: FilesWatchStarted | undefined;
};

export type FilesWatchEventResponse = FilesWatchEvent & {
  readonly id: number;
  readonly op: "watch.event";
};

const requestIdSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const rootHandleSchema = z.string().min(1).max(128);

export const filesWatchRequestSchema: z.ZodType<FilesWatchRequest> = z.strictObject({
  id: requestIdSchema,
  op: z.literal("watch"),
  root: rootHandleSchema,
  resume: filesWatchResumeSchema.optional(),
});

export const filesWatchOkResponseSchema: z.ZodType<FilesWatchOkResponse> = z.strictObject({
  id: requestIdSchema,
  op: z.literal("watch.ok"),
  root: rootHandleSchema,
  resume: filesWatchStartedSchema.optional(),
});

export const filesWatchEventResponseSchema: z.ZodType<FilesWatchEventResponse> = z.strictObject({
  id: requestIdSchema,
  op: z.literal("watch.event"),
  root: rootHandleSchema,
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  dirs: z.array(watchRelativePathSchema).max(FILES_WATCH_MAX_DIRS_PER_EVENT),
  files: z.array(filesWatchFileChangeSchema).max(FILES_WATCH_MAX_FILES_PER_EVENT),
  gitMetaChanged: z.boolean(),
  changesChanged: z.boolean(),
  branch: z.string().max(256).nullable().optional(),
  overflow: z.boolean().optional(),
  agentWrites: z.array(filesAgentWriteSchema).max(FILES_WATCH_MAX_AGENT_WRITES).optional(),
});

/** Return the canonical root-relative POSIX parent directory (`""` for root-level entries). */
export function parentRelativeDir(relativePath: string): string {
  const index = relativePath.lastIndexOf("/");
  return index <= 0 ? "" : relativePath.slice(0, index);
}

/** Format the canonical Peek status strip copy for an active agent write (FilePeek board). */
export function formatAgentWritingStatus(agentName: string | null | undefined): string {
  const trimmed = agentName?.trim();
  return trimmed ? `${trimmed} is writing this file` : "An agent is writing this file";
}
