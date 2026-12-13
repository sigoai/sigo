import { z } from "zod";

import { validateRelativePath } from "./paths.ts";

// Files channel binary frame wire contract (ADR-0038, SIGO-420):
// Frame layout: [uint32 big-endian headerLength][UTF-8 JSON header][optional raw binary payload].
// No base64 encoding; JSON headers are validated with Zod at every trust boundary.

export const FILES_CHANNEL_PATH: string = "/api/files/channel";
export const FILES_CHANNEL_PROTOCOL: string = "sigo.files.v1";
export const FILES_CHANNEL_CONTENT_TYPE: string = "application/vnd.sigo.files";
export const FILES_CHANNEL_VERSION: number = 1;

/** Maximum total frame size on the wire (1 MiB, aligned with Relay stream tunnel default). */
export const MAX_FILES_FRAME_BYTES: number = 1024 * 1024;
/** Maximum JSON header length inside a single frame (64 KiB). */
export const MAX_FILES_HEADER_BYTES: number = 64 * 1024;
/** Streaming payload chunk size (64 KiB, ADR-0038). */
export const FILES_CHUNK_BYTES: number = 64 * 1024;
/** Maximum concurrent in-flight operations per channel (ADR-0038). */
export const FILES_MAX_CONCURRENT_OPS: number = 8;
/** Maximum directory entries returned per `dir.list` response (ADR-0038). */
export const FILES_DIR_LIST_MAX_ENTRIES: number = 5_000;
/** Maximum single-child directory chain depth compacted on the server (ADR-0038). */
export const FILES_DIR_LIST_MAX_CHAIN_DEPTH: number = 10;
/** Server-side deadlines in milliseconds (ADR-0038). */
export const FILES_ROOT_OPEN_DEADLINE_MS: number = 5_000;
export const FILES_DIR_LIST_DEADLINE_MS: number = 5_000;
export const FILES_FILE_READ_DEADLINE_MS: number = 5_000;
export const FILES_DIFF_DEADLINE_MS: number = 10_000;

export type FilesOperationPriority = "pane" | "peek" | "prefetch";

export type FilesChannelEndReason =
  | "protocol_error"
  | "access_revoked"
  | "session_ended"
  | "core_changed"
  | "shutdown"
  | "backlog";

export const filesChannelEndReasonSchema: z.ZodType<FilesChannelEndReason> = z.enum([
  "protocol_error",
  "access_revoked",
  "session_ended",
  "core_changed",
  "shutdown",
  "backlog",
]);

export type FilesErrorCode =
  | "invalid_request"
  | "invalid_path"
  | "outside_root"
  | "root_not_found"
  | "terminal_not_found"
  | "not_found"
  | "not_directory"
  | "not_file"
  | "sensitive_prefetch_denied"
  | "cancelled"
  | "timeout"
  | "remote_machine_unsupported"
  | "unavailable"
  | "limit_exceeded"
  | "internal_error";

export const filesErrorCodeSchema: z.ZodType<FilesErrorCode> = z.enum([
  "invalid_request",
  "invalid_path",
  "outside_root",
  "root_not_found",
  "terminal_not_found",
  "not_found",
  "not_directory",
  "not_file",
  "sensitive_prefetch_denied",
  "cancelled",
  "timeout",
  "remote_machine_unsupported",
  "unavailable",
  "limit_exceeded",
  "internal_error",
]);

export const relativePathSchema: z.ZodType<string> = z.string().superRefine((value, ctx) => {
  const checked = validateRelativePath(value);
  if (!checked.ok) {
    ctx.addIssue({ code: "custom", message: checked.reason });
  }
});

export const requestIdSchema: z.ZodType<number> = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);
export const rootHandleSchema: z.ZodType<string> = z.string().min(1).max(128);

export interface DecodedFilesFrame<THeader> {
  readonly header: THeader;
  readonly payload: Uint8Array;
}

export class FilesFrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FilesFrameError";
  }
}
